"""Per-client rate limiting (SECURITY.md §4).

A token bucket per (rule, client address): each rule allows ``limit`` requests per ``window``
seconds, refilling continuously, so short bursts are fine but sustained hammering is not.
Requests over the limit get an RFC 9457 ``429`` with ``Retry-After``.

State lives in this process. Credify runs one API process, so that is exact here; with
several workers or hosts each would keep its own buckets, and a shared store (e.g. Redis)
would be needed. The client address is the peer as seen by uvicorn, which resolves
``X-Forwarded-For`` only for the configured trusted proxy (``FORWARDED_ALLOW_IPS``).
"""

from __future__ import annotations

import json
import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import structlog
from starlette.types import ASGIApp, Receive, Scope, Send

logger = structlog.get_logger("credify.rate_limit")


@dataclass(frozen=True, slots=True)
class Rule:
    """``limit`` requests per ``window`` seconds for requests this rule matches."""

    name: str
    limit: int
    window: float
    methods: frozenset[str] = frozenset()  # empty: any method
    path: str | None = None  # exact path; None: any path under ``prefix``
    prefix: str = ""

    def matches(self, method: str, path: str) -> bool:
        if self.methods and method not in self.methods:
            return False
        if self.path is not None:
            return path == self.path
        return path.startswith(self.prefix)


@dataclass(slots=True)
class _Bucket:
    tokens: float
    updated: float


@dataclass
class RateLimiter:
    rules: list[Rule]
    clock: Callable[[], float] = time.monotonic
    max_keys: int = 50_000
    _buckets: dict[tuple[str, str], _Bucket] = field(default_factory=dict)

    def check(self, method: str, path: str, client: str) -> tuple[str, float] | None:
        """None if allowed; otherwise the rule that refused it and seconds until a retry."""
        now = self.clock()
        for rule in self.rules:
            if not rule.matches(method, path):
                continue
            refused_for = self._take(rule, client, now)
            if refused_for is not None:
                return rule.name, refused_for
        return None

    def _take(self, rule: Rule, client: str, now: float) -> float | None:
        rate = rule.limit / rule.window
        key = (rule.name, client)
        bucket = self._buckets.get(key)
        if bucket is None:
            if len(self._buckets) >= self.max_keys:
                self._prune(now)
            bucket = self._buckets[key] = _Bucket(tokens=float(rule.limit), updated=now)
        else:
            bucket.tokens = min(rule.limit, bucket.tokens + (now - bucket.updated) * rate)
            bucket.updated = now
        if bucket.tokens >= 1:
            bucket.tokens -= 1
            return None
        return (1 - bucket.tokens) / rate

    def _prune(self, now: float) -> None:
        """Drop buckets idle long enough to be full again (they carry no state)."""
        longest = max((rule.window for rule in self.rules), default=0.0)
        stale = [key for key, b in self._buckets.items() if now - b.updated >= longest]
        for key in stale:
            del self._buckets[key]
        if len(self._buckets) >= self.max_keys:  # still full: forget the oldest half
            for key, _ in sorted(self._buckets.items(), key=lambda kv: kv[1].updated)[
                : self.max_keys // 2
            ]:
                del self._buckets[key]


def default_rules(
    *,
    login_per_minute: int,
    register_per_hour: int,
    refresh_per_minute: int,
    api_per_minute: int,
    prefix: str,
) -> list[Rule]:
    return [
        Rule("login", login_per_minute, 60, frozenset({"POST"}), f"{prefix}/auth/login"),
        Rule("register", register_per_hour, 3600, frozenset({"POST"}), f"{prefix}/auth/register"),
        Rule("refresh", refresh_per_minute, 60, frozenset({"POST"}), f"{prefix}/auth/refresh"),
        Rule("api", api_per_minute, 60, prefix=prefix),
    ]


class RateLimitMiddleware:
    def __init__(self, app: ASGIApp, limiter: RateLimiter) -> None:
        self.app = app
        self.limiter = limiter

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        client = scope.get("client")
        address = client[0] if client else "unknown"
        refused = self.limiter.check(scope["method"], scope["path"], address)
        if refused is None:
            await self.app(scope, receive, send)
            return
        rule, retry_after = refused
        seconds = max(1, math.ceil(retry_after))
        logger.warning("rate_limited", rule=rule, client=address, retry_after=seconds)
        request_id = structlog.contextvars.get_contextvars().get("request_id")
        body = json.dumps(
            {
                "type": "urn:credify:problem:rate-limited",
                "title": "Too many requests",
                "status": 429,
                "code": "RATE_LIMITED",
                "detail": f"Too many requests. Try again in {seconds} seconds.",
                "instance": scope["path"],
                "request_id": request_id,
                "retry_after": seconds,
            }
        ).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 429,
                "headers": [
                    (b"content-type", b"application/problem+json"),
                    (b"content-length", str(len(body)).encode()),
                    (b"retry-after", str(seconds).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
