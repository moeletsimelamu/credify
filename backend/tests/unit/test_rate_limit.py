from __future__ import annotations

import pytest

from app.core.rate_limit import RateLimiter, Rule, default_rules


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


def test_allows_a_burst_up_to_the_limit_then_refuses(clock: FakeClock) -> None:
    limiter = RateLimiter([Rule("login", 3, 60, frozenset({"POST"}), "/login")], clock=clock)
    assert [limiter.check("POST", "/login", "1.1.1.1") for _ in range(3)] == [None] * 3
    refused = limiter.check("POST", "/login", "1.1.1.1")
    assert refused is not None
    rule, retry_after = refused
    assert rule == "login"
    assert retry_after == pytest.approx(20.0)  # one token refills every 60 / 3 seconds


def test_tokens_refill_continuously(clock: FakeClock) -> None:
    limiter = RateLimiter([Rule("login", 3, 60, path="/login")], clock=clock)
    for _ in range(3):
        limiter.check("POST", "/login", "a")
    assert limiter.check("POST", "/login", "a") is not None
    clock.now += 20
    assert limiter.check("POST", "/login", "a") is None
    assert limiter.check("POST", "/login", "a") is not None


def test_clients_and_rules_are_counted_separately(clock: FakeClock) -> None:
    limiter = RateLimiter(
        [Rule("login", 1, 60, path="/login"), Rule("api", 100, 60, prefix="/")], clock=clock
    )
    assert limiter.check("POST", "/login", "a") is None
    assert limiter.check("POST", "/login", "b") is None  # another client
    assert limiter.check("GET", "/other", "a") is None  # another rule
    refused = limiter.check("POST", "/login", "a")
    assert refused is not None
    assert refused[0] == "login"
    assert refused[1] == pytest.approx(60.0)


def test_rules_only_match_their_method_and_path(clock: FakeClock) -> None:
    rule = Rule("login", 1, 60, frozenset({"POST"}), "/api/v1/auth/login")
    assert rule.matches("POST", "/api/v1/auth/login")
    assert not rule.matches("GET", "/api/v1/auth/login")
    assert not rule.matches("POST", "/api/v1/auth/login/extra")
    assert Rule("api", 1, 60, prefix="/api/v1").matches("DELETE", "/api/v1/anything")


def test_default_rules_cover_sign_in_registration_refresh_and_the_api() -> None:
    rules = {
        rule.name: rule
        for rule in default_rules(
            login_per_minute=10,
            register_per_hour=20,
            refresh_per_minute=30,
            api_per_minute=600,
            prefix="/api/v1",
        )
    }
    assert rules["register"].window == 3600
    assert rules["login"].matches("POST", "/api/v1/auth/login")
    assert not rules["api"].matches("GET", "/health/ready")  # probes are never limited


def test_idle_buckets_are_pruned_so_memory_stays_bounded(clock: FakeClock) -> None:
    limiter = RateLimiter([Rule("api", 10, 60, prefix="/")], clock=clock, max_keys=4)
    for client in "abcd":
        limiter.check("GET", "/", client)
    clock.now += 61  # every bucket is full again, so it carries no information
    limiter.check("GET", "/", "e")
    assert len(limiter._buckets) == 1


def test_a_flood_of_new_clients_cannot_grow_the_table_without_bound(clock: FakeClock) -> None:
    limiter = RateLimiter([Rule("api", 10, 60, prefix="/")], clock=clock, max_keys=10)
    for n in range(100):
        clock.now += 0.001
        limiter.check("GET", "/", f"client-{n}")
    assert len(limiter._buckets) <= 10
