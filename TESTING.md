# Credify — Testing

Every layer is tested where it is cheapest to test it, and CI runs all of it on every push (`.github/workflows/ci.yml`).

| Layer | Tool | Where | What it proves |
|---|---|---|---|
| Financial engines (pure) | pytest, golden vectors, property tests, `numpy-financial` cross-check | `backend/tests/unit` | Amortisation, affordability, allocation, arrears and settlement maths are exact to the cent |
| API and database | pytest + FastAPI TestClient against real PostgreSQL and the real Alembic migrations | `backend/tests/integration` | Every endpoint, permission, state transition, ownership rule, append-only trigger and the full lending lifecycle |
| ML pipeline | pytest, `--check` reproducibility modes | `ml/tests`, CI | Dataset hash, training, evaluation and fairness reports reproduce exactly |
| Web components | Vitest + Testing Library + axe-core (jsdom) | `frontend/src/**/*.test.ts(x)` | Forms, validation, data states, payments' idempotency keys, role-based UI, accessibility rules |
| End to end | Playwright (Chromium) + `@axe-core/playwright` against the Compose stack | `frontend/e2e` | The Definition-of-Done journeys through nginx, the API and PostgreSQL, with real CSP headers |
| Security and supply chain | gitleaks, pip-audit, npm audit | CI | No secrets in history; no known-vulnerable dependencies |

## 1. Backend

```bash
docker compose up -d db
```

```bash
cd backend && uv run pytest
```

Integration tests use the `credify_test` database (`CREDIFY_TEST_DATABASE_URL`) and are skipped if it is not set. They run the migrations down and up once per session and truncate between tests. The rate limiter is switched off in the shared test settings (tests sign in hundreds of times from one address) and switched on in `tests/integration/test_security.py`, which also covers request-size limits and security headers. About 4–5 minutes; coverage is reported with `--cov=app`.

## 2. ML pipeline

```bash
cd ml && uv run pytest && uv run python -m credify_ml.generate && uv run python -m credify_ml.train --check
```

`evaluate --check` and `fairness --check` confirm the committed reports reproduce (they need `evaluate` to have produced the artefact first).

## 3. Frontend unit and component tests

```bash
cd frontend && npm ci && npm test
```

`npm run coverage` adds coverage; `npx eslint . --max-warnings 0` includes the strict `jsx-a11y` rules. Components are tested against a small fetch router (`src/test/api.ts`) rather than a mock server, and every rendered form or page that matters is scanned with axe-core (colour contrast is checked in the end-to-end suite, where a real browser renders it).

## 4. End-to-end tests (Playwright)

The journeys run against a real stack: nginx serving the built SPA, the API, PostgreSQL, the synthetic demo data and an active credit-risk model. Use a separate Compose project so your development data is untouched:

```bash
export CREDIFY_SUBNET=172.30.82 API_HOST_PORT=8001 WEB_HOST_PORT=8091 POSTGRES_HOST_PORT=5434 CREDIFY_RATE_LIMIT_LOGIN_PER_MINUTE=60
```

The suite signs in about fifteen times a minute from one address, so the E2E stack raises the sign-in rate limit (default 10/min; the limiter stays on).

```bash
docker compose -p credify-e2e up -d --build
```

```bash
docker compose -p credify-e2e run --rm seed --credentials-file /app/.local/e2e-credentials.txt
```

Register the model (from `ml/`, after `generate`, `train` and `evaluate`; point `CREDIFY_DATABASE_URL` at `127.0.0.1:5434`):

```bash
uv run python -m credify_ml.register
```

Then run the suite (the global setup activates the model as the seeded administrator if none is active):

```bash
cd frontend && npx playwright install chromium && E2E_BASE_URL=http://127.0.0.1:8091 npm run e2e
```

Tear down with `docker compose -p credify-e2e down -v`. On failure, traces and screenshots are kept in `frontend/test-results/` (`npx playwright show-trace <file>`).

Every test also fails on a Content-Security-Policy violation, an uncaught page error or an unexpected console error, and the key pages are scanned with axe for WCAG 2.1 A/AA (contrast included).

### Definition of Done → automated coverage

| DoD step (docs/ROADMAP.md) | Playwright | Lower-level tests |
|---|---|---|
| 1. Create an applicant | `lending-lifecycle` · DoD 1 (register, sign in, create profile) | `test_applicants.py`, `ProfilePage` tests |
| 2. Submit a loan application | DoD 5 and 2 (draft, submit) | `test_applications.py`, `MyApplicationPage` tests |
| 3. Enter financial information | DoD 3 (employment, income, expenses, commitments) | `test_applicants.py`, `FinancialRecords` tests |
| 4. Generate an affordability assessment | DoD 4 (automatic at submission, then a new version on request) | `test_affordability.py`, golden vectors |
| 5. Generate a repayment schedule | DoD 5 and 2 (live preview, all 24 rows) | amortisation golden vectors and cross-check |
| 6. View an experimental credit risk assessment | DoD 6 and 7 (advisory frame, probability, band) | `test_credit_risk.py` |
| 7. Inspect prediction factors | DoD 6 and 7 (all 17 factors, chart) | exact-explanation tests |
| 8. Record a human lending decision | DoD 8 (maker–checker: officer recommends, analyst decides) | `test_lending_lifecycle.py`, `DecisionPanel` tests |
| 9. Track simulated repayments | DoD 9 (disburse, record a payment, allocation and recast visible to staff and applicant) | allocation and ledger tests |
| 10. View portfolio analytics | DoD 10 (KPIs, arrears, monthly trend) | analytics integration tests |
| 11. Run automated tests | CI runs every suite on every push, the E2E job included | — |
| 12. Follow documented setup instructions | The CI E2E job builds the stack from `.env.example` and README commands | Phase 10: the README was followed in a fresh clone and every suite passed there (ARCHITECTURE.md §20) |

`access-control.spec.ts` adds the security journeys: redirects for signed-out visitors, session restore and sign-out, applicants kept out of the back office, role-limited navigation backed by API refusals, and the security headers on pages and API responses.

## 5. CI

| Job | Steps |
|---|---|
| Backend | ruff, ruff format, mypy (strict), pytest with coverage against a PostgreSQL service, OpenAPI contract check |
| Frontend | generated API types match `openapi.json`, Prettier, ESLint (zero warnings), TypeScript, Vitest with coverage, production build |
| ML | ruff, mypy, pytest, dataset generation, `train --check`, `evaluate --check`, `fairness --check`; uploads the evaluated model for the E2E job |
| E2E | `.env` from `.env.example` with generated secrets, `docker compose up --build`, seed, register the model, Playwright; uploads the report on failure |
| Dependency audit | pip-audit (backend and ML locks), npm audit (high and critical) |
| Secrets scan | gitleaks over the full history |
