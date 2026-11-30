"""Rate limiting, request size limits and security headers through the real app."""

from __future__ import annotations

from collections.abc import Callable, Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from app.core.clock import FixedClock
from app.main import create_app
from app.modules.identity.models import Role, User
from tests.conftest import DEFAULT_PASSWORD, bearer, login, make_settings

pytestmark = pytest.mark.integration

LOGIN = "/api/v1/auth/login"


def _client(clock: FixedClock, **overrides: object) -> TestClient:
    return TestClient(create_app(make_settings(**overrides), clock=clock))


@pytest.fixture
def limited(clean_db: Engine, clock: FixedClock) -> Iterator[TestClient]:
    with _client(
        clock,
        rate_limit_enabled=True,
        rate_limit_login_per_minute=3,
        rate_limit_register_per_hour=2,
        rate_limit_api_per_minute=1000,
    ) as client:
        yield client


def test_sign_in_attempts_are_limited_per_client(limited: TestClient) -> None:
    body = {"email": "nobody@example.com", "password": "wrong-password"}
    statuses = [limited.post(LOGIN, json=body).status_code for _ in range(3)]
    assert statuses == [401, 401, 401]
    refused = limited.post(LOGIN, json=body)
    assert refused.status_code == 429
    assert refused.headers["content-type"] == "application/problem+json"
    assert int(refused.headers["retry-after"]) >= 1
    problem = refused.json()
    assert problem["code"] == "RATE_LIMITED"
    assert problem["request_id"] == refused.headers["x-request-id"]
    # Refusals carry the same security headers as every other response.
    assert refused.headers["x-content-type-options"] == "nosniff"


def test_registration_is_limited_per_client(limited: TestClient) -> None:
    def register(n: int) -> int:
        response = limited.post(
            "/api/v1/auth/register",
            json={
                "email": f"new{n}@example.com",
                "password": DEFAULT_PASSWORD,
                "full_name": "New Applicant",
            },
        )
        return int(response.status_code)

    assert [register(n) for n in range(3)] == [201, 201, 429]


def test_other_endpoints_have_their_own_budget(
    limited: TestClient, make_user: Callable[..., User]
) -> None:
    for _ in range(3):
        limited.post(LOGIN, json={"email": "x@example.com", "password": "nope"})
    assert limited.post(LOGIN, json={"email": "x@example.com", "password": "n"}).status_code == 429
    assert limited.get("/health/live").status_code == 200
    assert limited.get("/api/v1/products").status_code == 401  # reached auth, not the limiter


def test_the_limiter_is_off_only_where_configured(
    clean_db: Engine, clock: FixedClock, make_user: Callable[..., User]
) -> None:
    officer = make_user(Role.LOAN_OFFICER)
    with _client(clock, rate_limit_enabled=False) as client:
        for _ in range(15):
            client.post(LOGIN, json={"email": "x@example.com", "password": "nope"})
        assert login(client, officer.email)


def test_oversized_bodies_are_refused_before_parsing(
    clean_db: Engine, clock: FixedClock, make_user: Callable[..., User]
) -> None:
    officer = make_user(Role.LOAN_OFFICER)
    with _client(clock, max_request_bytes=2048) as client:
        token = login(client, officer.email)
        declared = client.post(
            "/api/v1/applicants", headers=bearer(token), content=b"{" + b" " * 4096 + b"}"
        )
        assert declared.status_code == 413
        assert declared.json()["code"] == "PAYLOAD_TOO_LARGE"

        def chunks() -> Iterator[bytes]:  # no Content-Length: the stream is counted instead
            yield b'{"first_name": "'
            for _ in range(10):
                yield b"x" * 512
            yield b'"}'

        streamed = client.post(
            "/api/v1/applicants",
            headers={**bearer(token), "Content-Type": "application/json"},
            content=chunks(),
        )
        assert streamed.status_code == 413
        assert streamed.json()["code"] == "PAYLOAD_TOO_LARGE"

        small = client.post("/api/v1/applicants", headers=bearer(token), json={})
        assert small.status_code != 413


def test_security_headers_and_production_hsts(clean_db: Engine, clock: FixedClock) -> None:
    with _client(clock) as client:
        headers = client.get("/health/live").headers
    assert headers["content-security-policy"].startswith("default-src 'none'")
    assert headers["cross-origin-opener-policy"] == "same-origin"
    assert headers["cross-origin-resource-policy"] == "same-origin"
    assert "camera=()" in headers["permissions-policy"]
    assert "strict-transport-security" not in headers  # plain http in development

    with _client(
        clock, environment="production", cookie_secure=True, rate_limit_enabled=True
    ) as client:
        production = client.get("/health/live")
    assert production.headers["strict-transport-security"].startswith("max-age=31536000")
    assert client.app.openapi_url is None  # type: ignore[attr-defined]


def test_production_refuses_to_start_without_rate_limiting() -> None:
    with pytest.raises(ValueError, match="rate limiting"):
        make_settings(environment="production", cookie_secure=True, rate_limit_enabled=False)
