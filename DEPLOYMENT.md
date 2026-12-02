# Credify — Running the stack

> **Scope: local Docker Compose only.** Credify is an educational simulation with synthetic data. Cloud deployment, domains and TLS are deliberately out of scope until the portfolio-wide phase (docs/ROADMAP.md); §8 lists what a real deployment would need.

The [README quick start](README.md#quick-start) gets the stack running in five steps. This document is the reference behind it.

## 1. Services

| Service | Image | Host address | Purpose |
|---|---|---|---|
| `db` | `postgres:16-alpine` | `127.0.0.1:${POSTGRES_HOST_PORT:-5433}` | PostgreSQL. Data in the `pgdata` volume. On first start, `docker/postgres/init` also creates the test database (`POSTGRES_TEST_DB`). |
| `migrate` | built from `backend/` | — | Runs `alembic upgrade head`, then exits. `api` waits for it. |
| `api` | built from `backend/` | `127.0.0.1:${API_HOST_PORT:-8000}` | FastAPI on uvicorn (one process, non-root user). Mounts `ml/artefacts/registry` read-only at `/models`. Healthy when `/health/ready` returns 200. |
| `web` | built from `frontend/` | `127.0.0.1:${WEB_HOST_PORT:-8090}` | nginx (unprivileged image, port 8080 inside) serving the built SPA and proxying `/api` and `/health` to `api`. |
| `seed` | built from `backend/` | — | One-shot demo data (`profiles: ["seed"]`, so `up` doesn't start it). |

All published ports bind to `127.0.0.1` only. The services share one network with a fixed subnet, `${CREDIFY_SUBNET:-172.30.81}.0/24`; `web` always has the address `.10`, which is the only proxy the API trusts for `X-Forwarded-For` (SECURITY.md §4).

## 2. Configuration

Compose reads `.env` (copied from `.env.example`). Never commit it.

| Variable | Default | Used by | Meaning |
|---|---|---|---|
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `credify`, `credify`, — | db, API URL | Database name, user and password. The API's connection URL is built from them. |
| `POSTGRES_TEST_DB` | `credify_test` | db | Created on the first start, for the backend's integration tests. |
| `POSTGRES_HOST_PORT`, `API_HOST_PORT`, `WEB_HOST_PORT` | `5433`, `8000`, `8090` | Compose | Host ports. |
| `CREDIFY_SUBNET` | `172.30.81` | Compose | First three octets of the network's /24. Change it if Docker reports an overlapping pool. |
| `CREDIFY_ENVIRONMENT` | `development` | api | `production` turns on the production guards (§8). |
| `CREDIFY_JWT_SECRET` | — | api | At least 32 random characters; placeholder-looking values are refused. |
| `CREDIFY_CORS_ORIGINS` | `http://localhost:5173` | api | Comma-separated origins allowed to call the API cross-origin. The bundled web app and the Vite dev server are same-origin, so this matters only if you serve the SPA elsewhere. |
| `CREDIFY_COOKIE_SECURE` | `false` | api | Must be `true` behind HTTPS (and is enforced in production). `false` only for `http://127.0.0.1`. |
| `CREDIFY_LOG_LEVEL` | `INFO` | api | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `CREDIFY_RATE_LIMIT_LOGIN_PER_MINUTE` | `10` | api | Sign-in attempts per client per minute. |
| `CREDIFY_DATABASE_URL` | — | host tools | Connection URL for tools run on the host (Alembic, `credify_ml.register`); points at `127.0.0.1:POSTGRES_HOST_PORT`. Inside Compose the URL is built for you. |
| `CREDIFY_TEST_DATABASE_URL` | — | backend tests | The test database on the host port. |

Other API settings keep their defaults inside Compose. To change one, add it to the `api-env` block in `docker-compose.yml`:

| Setting | Default | Meaning |
|---|---|---|
| `CREDIFY_ACCESS_TOKEN_TTL_MINUTES` | 15 | Access token lifetime (1–60). |
| `CREDIFY_REFRESH_TOKEN_TTL_DAYS` | 7 | Refresh token lifetime (1–30). |
| `CREDIFY_LOGIN_MAX_ATTEMPTS`, `CREDIFY_LOGIN_LOCKOUT_MINUTES` | 5, 15 | Per-account lockout after failed sign-ins. |
| `CREDIFY_RATE_LIMIT_ENABLED` | `true` | Cannot be `false` in production. |
| `CREDIFY_RATE_LIMIT_REGISTER_PER_HOUR`, `…_REFRESH_PER_MINUTE`, `…_API_PER_MINUTE` | 20, 30, 600 | The other per-client limits. |
| `CREDIFY_MAX_REQUEST_BYTES` | 1048576 | Largest request body (nginx also caps at 1 MiB). |
| `CREDIFY_LOG_JSON` | `true` | Structured JSON logs. |
| `CREDIFY_MODEL_DIR` | `/models` in Compose | Where registered model files are read from. |

## 3. Everyday operations

| Task | Command |
|---|---|
| Start or update (rebuilds images, runs new migrations) | `docker compose up --build -d` |
| Stop (keeps data) | `docker compose stop` |
| Status and health | `docker compose ps` |
| Follow the API's logs | `docker compose logs -f api` |
| Create an administrator | `docker compose exec api python -m app.cli create-admin --email <email> --full-name "<name>"` |
| Load the demo data | `docker compose run --rm seed` (refuses a database that already has users; add `--reset` to replace the demo data, `--seed N` / `--as-of YYYY-MM-DD` to vary it) |
| Run the arrears job (optionally "as of" a later date) | `docker compose exec api python -m scripts.run_arrears_job --as-of 2027-01-31` |
| Open a SQL shell | `docker compose exec db psql -U credify -d credify` |

`--reset` keeps registered model versions, so a model doesn't need registering again after reseeding.

### Model versions

1. From `ml/`: `uv run python -m credify_ml.generate`, `uv run python -m credify_ml.evaluate` and `uv run python -m credify_ml.register`. `register` copies the file into `ml/artefacts/registry/<name>/<version>/` and records a `CANDIDATE` with its SHA-256 in the database named by `CREDIFY_DATABASE_URL`.
2. An administrator activates it on **Risk models** (or `POST /api/v1/models/{id}/activate`). The API re-hashes the file and checks its scikit-learn version and feature list first; the previously active version is retired, and the change is audited.
3. `/health/ready` re-hashes the active model's file on every probe; a missing or altered file makes the API unready.

## 4. Backups and restore

```bash
docker compose exec -T db pg_dump -U credify -d credify -Fc > credify-backup.dump
```

```bash
docker compose exec -T db pg_restore -U credify -d credify --clean --if-exists < credify-backup.dump
```

Back up `ml/artefacts/registry/` alongside the dump: a registered model needs its file. The dump contains synthetic data only, but treat it as you would real data.

## 5. Resetting

| Goal | Command |
|---|---|
| Fresh demo data, same database | `docker compose run --rm seed --reset` |
| Remove everything, database included | `docker compose down -v` |

After `down -v`, the next `up` recreates the database (including the test database) and runs all migrations. Registered model files stay in `ml/artefacts/registry`; register them again to record them in the new database.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Bind for 127.0.0.1:8090 failed: port is already allocated` | Another stack uses the port. Set `WEB_HOST_PORT` (or `API_HOST_PORT`, `POSTGRES_HOST_PORT`) in `.env`. |
| `Pool overlaps with other one on this space` | Another Docker network uses `172.30.81.0/24`. Set `CREDIFY_SUBNET` to a free private prefix, e.g. `172.30.90`. |
| `migrate` exits with `Can't locate revision` | The `migrate` image is older than the code. Run `docker compose up --build -d` (it rebuilds every service). |
| `/health/ready` returns 503 with `artefact failed verification` | The active model's file changed or disappeared. Restore it from backup, or register and activate a new version. |
| Every score says "no credit-risk model is active" | Register a model and activate it (§3). |
| `429 Too many requests` | A rate limit (SECURITY.md §4). Wait for `Retry-After`; for automated test runs, raise `CREDIFY_RATE_LIMIT_LOGIN_PER_MINUTE`. |
| Seed fails with `Permission denied: 'C:'` in Git Bash on Windows | Git Bash rewrites `/app/...` arguments. Prefix the command with `MSYS_NO_PATHCONV=1`, or use PowerShell. |
| Payments fail after you exposed the app on another host name over plain HTTP | Ports bind to `127.0.0.1` by design. Browsers only give the payment screens' `crypto.randomUUID` (used for idempotency keys) to secure contexts: `localhost`, `127.0.0.1` or HTTPS. |
| A second copy of Credify (another clone) took over the first one's containers or data | `docker-compose.yml` names the project `credify`. Give the second copy its own name with `docker compose -p <name> …` on every command, plus its own ports and `CREDIFY_SUBNET`. |
| Docker becomes unresponsive while building | Builds need memory. Stop other stacks, or don't build while the test suites run. |

## 7. Development servers

For day-to-day work you can run the API and the web app on the host instead (see the README's Development section): `docker compose up -d db`, then `uv run uvicorn --factory app.main:create_app --reload` in `backend/` and `npm run dev` in `frontend/` (<http://localhost:5173>).

## 8. Towards a real deployment (not done)

Before Credify could run anywhere but a developer's machine it would need, at least:

- **TLS** in front of nginx, `CREDIFY_ENVIRONMENT=production` and `CREDIFY_COOKIE_SECURE=true`. In production the API refuses insecure cookies and disabled rate limiting, turns off `/docs` and the OpenAPI document, and sends HSTS.
- **Secrets** from a secret manager instead of `.env`, and a rotated JWT secret.
- **A managed PostgreSQL** with automated backups and point-in-time recovery.
- **Shared rate-limit state** (e.g. Redis) or an edge limiter before running more than one API process.
- **Signed model artefacts** or a non-executable model format, and a deployment pipeline for model versions.
- **Monitoring and alerting** on the structured logs, readiness and error rates; model drift monitoring.
- **The accepted risks** in SECURITY.md §6 revisited: MFA, password reset with email verification, and an anti-automation challenge instead of hard account lockout.
- **Real data** would also need a privacy and regulatory review that this project does not attempt.
