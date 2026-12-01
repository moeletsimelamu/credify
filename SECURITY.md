# Credify — Security

> **Educational project. Synthetic data only.** Credify is a portfolio simulation. It must not hold real personal or financial data, and it is not hardened or certified for production use. This document records how it is protected anyway, what was reviewed, and what is knowingly left open.

## 1. Reporting a problem

This is a personal portfolio repository. Please open a private security advisory on the GitHub repository (Security → Advisories → Report a vulnerability) rather than a public issue. Never include real personal data in a report.

## 2. Scope and assets

| Asset | Why it matters (even when synthetic) |
|---|---|
| Accounts and sessions | Access to everything below; staff roles can decide on loans. |
| Applicant profiles and financial records | Personal and financial information (synthetic here, but treated as real). |
| Lending decisions, recommendations and the audit log | Integrity: who decided what, on which evidence. |
| Loan ledger (transactions, schedules, charges) | Integrity of money movements, even simulated. |
| Model artefacts | A tampered model would mis-score applicants; a malicious pickle could run code. |
| Secrets (`CREDIFY_JWT_SECRET`, database password) | Forge tokens, read the database. |

Out of scope: real payment rails, KYC, credit bureaux and cloud deployment (deferred to the portfolio phase; see docs/ROADMAP.md).

## 3. Threat model (STRIDE review, Phase 9)

Trust boundaries: browser ↔ nginx (`web`) ↔ API ↔ PostgreSQL; the offline ML pipeline ↔ the read-only model directory; staff roles ↔ applicants.

| # | Threat | Where | Mitigation | Status |
|---|---|---|---|---|
| S1 | Password guessing / credential stuffing | `POST /auth/login` | Argon2id; generic error; per-account lockout (5 failures → 15 min); **per-client rate limit (10/min)**; every failure audited with the client address | ✅ (rate limit added in Phase 9) |
| S2 | Stolen access token | Browser | Access JWT lives in memory only (15 min, HS256 with issuer, type and required claims checked); never in storage or URLs | ✅ |
| S3 | Stolen or replayed refresh token | Cookie | Opaque 256-bit token, stored hashed, `HttpOnly; SameSite=Strict; Secure` (prod), path-scoped to `/api/v1/auth`, rotated on every use; reuse revokes the whole family; refreshes serialised across tabs so honest clients never trip reuse | ✅ |
| S4 | Spoofed client address (evading limits, falsifying audit) | `X-Forwarded-For` | uvicorn trusts the header only from the web proxy's fixed address (`FORWARDED_ALLOW_IPS`); nginx **replaces** any client-supplied value | ✅ (fixed in Phase 9 — behind nginx every client previously looked like the proxy) |
| T1 | Tampering with another applicant's data (IDOR) | Applicants, applications, loans | Ownership checks in every service; integration tests prove applicants cannot read or change others' records | ✅ |
| T2 | Lost updates / double submission | State transitions, payments | Optimistic locking (`If-Match`, version column, `FOR UPDATE`); `Idempotency-Key` on repayments and settlement, one key per intended payment in the UI; workflow buttons wait while another command on the same application is in flight | ✅ (the last added in Phase 9, after the E2E suite caught a stale-version race) |
| T3 | Model artefact tampering or malicious pickle | `CREDIFY_MODEL_DIR` | Loaded only from a read-only mount, only if the bytes match the registered SHA-256, only with the same scikit-learn version and feature list; no upload endpoint; activation is admin-only and audited; readiness re-hashes the active file | ✅ — residual: joblib is pickle, so a compromised *registry database and file* together would still run code (R4) |
| T4 | Mass assignment / unexpected fields | All write endpoints | Pydantic models with `extra="forbid"`; separate create/update schemas; server-derived fields (status, version, owner) never accepted | ✅ |
| R1 | A decision cannot be traced | Decisions, risk, ledger | Append-only tables enforced by database triggers (audit events, history, assessments, transactions); decisions record cited evidence, `departs_from_model` and maker–checker | ✅ |
| I1 | Applicants learn their experimental score | Status history | Scores are staff-only; the history reason is redacted for applicants | ✅ (leak fixed in Phase 8) |
| I2 | Error responses leak internals | All | RFC 9457 problems with generic 500s; request IDs instead of stack traces; validation errors never echo submitted input; logs never contain secrets or passwords | ✅ |
| I3 | Account enumeration | `POST /auth/register` | Registration says an email is taken (usability trade-off); login does not distinguish unknown accounts and takes constant time | ⚠️ accepted (R2), slowed by the registration rate limit (20/hour per client) |
| I4 | Clickjacking, MIME sniffing, referrer leaks | Browser | `frame-ancestors 'none'` / `X-Frame-Options: DENY`, `nosniff`, strict referrer policy on both the SPA and the API | ✅ |
| I5 | Cross-site scripting | SPA | React escaping; no `dangerouslySetInnerHTML`; **CSP** `script-src 'self'` with no inline script; API responses are JSON with `default-src 'none'` | ✅ (CSP added in Phase 9) |
| I6 | CSRF | Cookie-authenticated endpoints | Only refresh/logout use the cookie; `SameSite=Strict`; everything else needs the in-memory bearer token; CORS limited to the configured origin | ✅ |
| D1 | Request flooding | API | Per-client token bucket (600 requests/min; tighter on login, registration, refresh); `429` problem with `Retry-After` | ✅ — residual: in-memory per process (R3) |
| D2 | Oversized bodies | API, nginx | 1 MiB limit in nginx and in the API (declared and streamed bodies → `413`) | ✅ |
| D3 | Expensive queries | Lists, analytics | Pagination capped at 100; bounded analytics date ranges; indexes on filtered columns | ✅ |
| E1 | Privilege escalation | Role-protected endpoints | Server-side permission dependency on every route; the UI hides controls only for usability; admins cannot change their own role or deactivate themselves; maker ≠ checker enforced server-side | ✅ |
| E2 | Container escape impact | Images | API runs as a non-root user; nginx uses the unprivileged image (uid 101, port 8080); ports published on 127.0.0.1 only; model directory read-only | ✅ |
| E3 | Vulnerable dependencies | Python, npm | Locked versions; `pip-audit` (backend and ML) and `npm audit` in CI; gitleaks on every push | ✅ |

## 4. Controls in detail

**Authentication.** Argon2id (`argon2-cffi` defaults, rehash on login when parameters change). Passwords: 12–128 characters, no composition rules (NIST SP 800-63B). Access tokens: 15 minutes. Refresh tokens: 7 days, rotated, reuse detection. Sessions are restored in the SPA from the cookie only.

**Authorisation.** Roles map to permissions in one table (`identity/permissions.py`); routes require permissions; services enforce ownership and workflow rules (maker–checker, assignment, statuses).

**Rate limiting** (`app/core/rate_limit.py`). Token bucket per client address and rule:

| Rule | Limit | Setting |
|---|---|---|
| Sign in | 10 / minute | `CREDIFY_RATE_LIMIT_LOGIN_PER_MINUTE` |
| Register | 20 / hour | `CREDIFY_RATE_LIMIT_REGISTER_PER_HOUR` |
| Token refresh | 30 / minute | `CREDIFY_RATE_LIMIT_REFRESH_PER_MINUTE` |
| Any other `/api/v1` call | 600 / minute | `CREDIFY_RATE_LIMIT_API_PER_MINUTE` |

Health probes are never limited. The limiter cannot be disabled in production (settings validation refuses to start).

**Client address.** uvicorn runs with `--proxy-headers`; Compose sets `FORWARDED_ALLOW_IPS` to the web container's fixed address (`<CREDIFY_SUBNET>.10`). nginx sets `X-Forwarded-For` to the connecting address, discarding anything the client sent.

**Headers.**

| Response | Headers |
|---|---|
| API (all, including errors, 413 and 429) | `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Permissions-Policy`; `Strict-Transport-Security` in production |
| SPA (nginx) | `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`, plus the same framing, sniffing, referrer, opener and permissions headers. `'unsafe-inline'` for styles only, because Radix dialogs inject a scroll-lock `<style>` element. |

The Playwright suite fails on any CSP violation or console error, so a header change that breaks the app is caught.

**Secrets.** Only placeholders in `.env.example`; settings refuse short or placeholder-looking JWT secrets; `.env`, credentials files and model binaries are git-ignored; gitleaks scans history in CI. Seeded demo passwords are random per run and written to a git-ignored file.

**Data minimisation.** The staff directory exposes names and roles, not emails. Documents are metadata only (no file content is stored). The audit log never stores secrets.

## 5. Dependency audit (2026-11-30)

| Ecosystem | Tool | Result |
|---|---|---|
| Backend (Python, all groups, from `uv.lock`) | `pip-audit 2.10.1` with hashes | No known vulnerabilities |
| ML pipeline (Python) | `pip-audit 2.10.1` with hashes | No known vulnerabilities |
| Frontend (npm, `package-lock.json`) | `npm audit` | 0 vulnerabilities |

CI repeats these checks on every push (`dependency-audit` job): any known vulnerability in the Python locks, or a high or critical one in npm, fails the build.

The gate has already been used: later on 2026-12-01 it failed on a newly published critical advisory for `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m, command injection on Windows when spawning batch files), a development-only dependency of ESLint that never ships in the app. `npm audit fix` moved the lock file to 7.1.2 within the allowed range.

## 6. Residual risks (accepted for an educational project)

| # | Risk | Why accepted / what production would need |
|---|---|---|
| R1 | Account lockout can be triggered by someone who knows an email (denial of service on that account) | Lockout is short (15 min) and audited; production would add CAPTCHA or risk-based challenges instead of hard lockout. |
| R2 | Registration reveals whether an email exists | Slowed by rate limiting; production would send a verification email for both cases. |
| R3 | Rate-limit state is in memory and per process | Credify runs one API process. Several workers or hosts need a shared store (Redis) or an edge limiter. |
| R4 | joblib artefacts are pickles | SHA-256 verification, a read-only mount and admin-only activation limit this to an attacker who controls both the registry and the files; production would sign artefacts or use a non-executable format (e.g. ONNX). |
| R5 | No multi-factor authentication or password reset | Out of scope for the simulation. |
| R6 | HTTPS is not terminated locally | Compose binds to 127.0.0.1 and uses `CREDIFY_COOKIE_SECURE=false` for http; production must run behind TLS (the settings refuse insecure cookies in production). |
| R7 | `style-src 'unsafe-inline'` in the SPA's CSP | Needed by Radix's scroll lock; scripts remain strictly same-origin. |
