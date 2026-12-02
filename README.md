# Credify

**A simulated digital lending and credit-assessment platform** — applicant onboarding, loan applications, transparent affordability calculations, an experimental and explainable credit-risk model, human-in-the-loop lending decisions, repayment tracking and portfolio analytics.

> ⚠️ **Educational project. Synthetic data only.** Credify does not connect to any real financial institution, credit bureau or payment provider, and its outputs are not legally compliant lending decisions. The machine-learning model is experimental and advisory; a person always records the final decision.

## What it does

| Who | What they can do |
|---|---|
| **Applicant** | Register, enter personal and financial details (employment, income, expenses, existing credit), preview a repayment schedule, apply, answer information requests, see the decision with plain-language reasons, follow their loan and make simulated payments or settle early. |
| **Loan officer** | Work a queue of applications, take one on, review it, run a fresh affordability assessment, ask the applicant for more information, recommend approval or decline, open the loan (simulated disbursement) and record repayments. |
| **Credit analyst** | Inspect the experimental risk score and every factor behind it (clearly marked advisory), and record the final decision — never on an application they recommended (maker–checker). |
| **Administrator** | Manage staff, loan products and model versions (activate a verified model), read the append-only audit log. |
| **Everyone on staff** | Portfolio reporting: approvals, disbursements, arrears buckets, collections and a monthly trend. |

Money is exact decimal arithmetic throughout, every assessment and decision is versioned and audited, and the model never decides anything on its own.

## Status

All ten planned phases are complete ([docs/ROADMAP.md](docs/ROADMAP.md)):

| Phase | Scope |
|---|---|
| 1 | Requirements, domain model, architecture |
| 2 | Backend foundation, database, authentication |
| 3 | Applicants, loan products, applications and the review workflow |
| 4 | Affordability and repayment engines, versioned assessments, schedule previews |
| 5 | Recommendations, maker–checker decisions, loan accounts, repayments, arrears, settlement, analytics, demo seed |
| 6 | Synthetic dataset, shared feature builder, model training |
| 7 | Evaluation, calibration, fairness, explanations, model registry, risk scoring, model card |
| 8 | Web app: applicant portal, back-office workspace, loan servicing, reporting, admin |
| 9 | Threat-model review, rate limiting, security headers, dependency audit, Playwright end-to-end tests |
| 10 | Final engineering review and documentation |

## Technology

| Layer | Choices |
|---|---|
| API | Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, PostgreSQL 16, Argon2id, JWT + rotating refresh cookies |
| Web app | React 19, TypeScript (strict), Vite, React Router, TanStack Query, React Hook Form + Zod, Radix UI, Recharts, Tailwind CSS |
| ML (offline) | scikit-learn, pandas, NumPy — logistic regression served, with exact per-prediction explanations |
| Tooling | uv, npm, Docker Compose, nginx, GitHub Actions; ruff, mypy, ESLint, Prettier; pytest, Vitest, Playwright, axe-core; gitleaks, pip-audit, npm audit |

## Quick start

Prerequisites: **Docker with Compose v2** and about 4 GB of free memory. To score applications with the model you also need **[uv](https://docs.astral.sh/uv/)** (it installs Python 3.12 for you).

**1. Configure.** Copy the example settings and replace every `<placeholder>`:

```bash
cp .env.example .env
```

Generate the two secrets with this command (run it twice), then paste the results over `<generate-a-local-db-password>` / `<db-password>` (the same value in all three places) and `<generate-a-random-48-byte-value>`:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

**2. Start the stack** (database, migrations, API and web app):

```bash
docker compose up --build -d
```

The web app is at <http://127.0.0.1:8090> and the API at <http://127.0.0.1:8000> (interactive docs at `/docs`, readiness at `/health/ready`). If a port or the Compose subnet is already in use on your machine, change `WEB_HOST_PORT`, `API_HOST_PORT`, `POSTGRES_HOST_PORT` or `CREDIFY_SUBNET` in `.env`.

**3. Prepare the credit-risk model** (optional: without an active model, each scoring attempt is recorded as failed and review carries on without a score). From `ml/`:

```bash
uv sync
```

```bash
uv run python -m credify_ml.generate
```

```bash
uv run python -m credify_ml.evaluate
```

```bash
uv run python -m credify_ml.register
```

These generate the synthetic dataset, fit and evaluate the model, and register it as a candidate in the database named in `.env` (about a minute). The API reads the file from `ml/artefacts/registry`, mounted read-only.

**4. Load the demo data** — staff for every role, three products, 40 applicants with applications in every status and 15 loan accounts with on-time, late, in-arrears, prepaid and settled histories:

```bash
docker compose run --rm seed
```

The generated passwords are written to `.local/demo-credentials.txt` (git-ignored; every address uses the reserved `credify-demo.example` domain). Add `--reset` to replace existing demo data. To start empty instead, create just an administrator (you are prompted for a password):

```bash
docker compose exec api python -m app.cli create-admin --email admin@example.com --full-name "Platform Admin"
```

**5. Activate the model.** Sign in as the demo administrator, open **Risk models** and activate `credify-pd 1.0.0`. The API verifies the file's SHA-256 before it accepts it. Applications submitted from then on are scored; the demo book's earlier submissions keep their "scoring failed" record (assessments are append-only).

### A tour

1. **Register** a new applicant at <http://127.0.0.1:8090/register>, add your details and finances, start an application and watch the repayment schedule update, then submit it. It is assessed and scored automatically.
2. Sign in as a **loan officer**, open it from the work queue, *Assign to me*, *Start review*, look at the affordability waterfall, and recommend.
3. Sign in as a **credit analyst**: the *Credit risk* tab shows the advisory probability, band and every factor; the *Decision* tab records the human decision.
4. Back as the officer, open the loan and record a payment; the applicant sees it in their portal.
5. Look at **Portfolio** for the book as a whole. The arrears job moves time forward if you want to see arrears develop:

```bash
docker compose exec api python -m scripts.run_arrears_job --as-of 2027-01-31
```

[DEPLOYMENT.md](DEPLOYMENT.md) covers the stack in more depth: every setting, backups, upgrades, resets and troubleshooting.

## Tests

| Suite | Command | Where it runs |
|---|---|---|
| Backend (unit and integration against PostgreSQL) | `cd backend && uv run pytest` | host, with `docker compose up -d db` |
| ML pipeline and reproducibility | `cd ml && uv run pytest` | host |
| Web components | `cd frontend && npm test` | host |
| End to end (Playwright) | `cd frontend && npm run e2e` | against a Compose stack |

[TESTING.md](TESTING.md) explains each suite, how to run the end-to-end tests against an isolated stack, and how every Definition-of-Done step is covered. CI runs all of it, plus the dependency audit and a secrets scan, on every push.

## Development

### Backend

```bash
docker compose up -d db
```

```bash
cd backend && uv sync && uv run alembic upgrade head
```

```bash
uv run uvicorn --factory app.main:create_app --reload
```

Checks: `uv run ruff check . && uv run ruff format --check . && uv run mypy app tests scripts`.

### Web app

```bash
cd frontend && npm ci && npm run dev
```

The app opens at <http://localhost:5173>; Vite proxies `/api` and `/health` to the API on <http://127.0.0.1:8000> (set `CREDIFY_API_PROXY_TARGET` to use another address). Checks: `npm run format:check && npx eslint . --max-warnings 0 && npm run typecheck`.

After changing the API, regenerate the contract and the TypeScript types (CI fails if they are stale):

```bash
cd backend && uv run python -m scripts.export_openapi && cd ../frontend && npm run gen:api
```

### ML pipeline

Training never happens inside the API. [`ml/README.md`](ml/README.md) describes every command; `uv run python -m credify_ml.train --check` confirms the committed training metrics reproduce.

## Repository layout

```
credify/
├── backend/          FastAPI modular monolith: app/core, app/modules/<domain>, migrations, scripts, tests
├── frontend/         React SPA: src/features/<area>, src/shared (design system), e2e (Playwright), nginx config
├── ml/               Offline pipeline: generate → train → evaluate → fairness → register; committed reports
├── docker/           Postgres initialisation (creates the test database)
├── docs/             ROADMAP.md, ML_STRATEGY.md
├── docker-compose.yml, .env.example, .github/workflows/ci.yml
└── *.md              Architecture, data, finance, model, security, testing and deployment documents
```

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — modules, roles and permissions, domain model, state machine, decisions for every phase
- [DATABASE.md](DATABASE.md) — schema, constraints, append-only tables, concurrency
- [FINANCIAL_CALCULATIONS.md](FINANCIAL_CALCULATIONS.md) — formulas, rounding rules, worked examples
- [docs/ML_STRATEGY.md](docs/ML_STRATEGY.md) — synthetic data, feature policy, evaluation, fairness
- [MODEL_CARD.md](MODEL_CARD.md) — what the experimental model is, how it performs, its fairness and limits
- [DATA_DICTIONARY.md](DATA_DICTIONARY.md) — every dataset field, feature source and excluded attribute
- [SECURITY.md](SECURITY.md) — threat model, controls, dependency audit and accepted risks
- [TESTING.md](TESTING.md) — test suites and Definition-of-Done coverage
- [DEPLOYMENT.md](DEPLOYMENT.md) — running, configuring and maintaining the local Compose stack
- [docs/ROADMAP.md](docs/ROADMAP.md) — phases and Definition of Done

## Limitations

Credify is a portfolio simulation. It runs locally over plain HTTP, has no multi-factor authentication, password reset or email, keeps rate-limit state in one process, and is not deployed anywhere; production would need the changes listed in [SECURITY.md](SECURITY.md) §6 and [DEPLOYMENT.md](DEPLOYMENT.md) §8. The model's metrics describe how well it recovers a documented synthetic process, not real-world credit risk.

## Project ownership

Credify is a solo portfolio project. All commits are authored by the project owner.
