# Docker Compose, Vercel, Render Free & Railway Runbook

This runbook documents the audited deployment configuration for the ChainMcp
control plane (`apps/api` and `apps/web`) and the exact commands to verify and
deploy it with Docker Compose, Vercel, Render Free (`render.yaml`), and Railway
(`railway.json`). See the [Deployment Guide](./deployment.md) for generated
standalone servers, HTTP hardening, and general platform guidance.

## 1. Audited Artifacts

### Database migrations (`apps/api/migrations/`)

Migrations `0001`–`0005` are immutable historical migrations and are **never
edited** once applied. The migrator records a SHA-256 checksum for every applied
file and refuses to continue on drift; add a new numbered migration instead.

| Migration                             | Purpose                                                                                                                                                                |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_initial_chain_mcp.sql`          | Creates the `chain_mcp` schema, control-plane tables (`tenants`, `tenant_members`, `contracts`, `contract_revisions`, `bundles`, `bundle_revisions`), and enables RLS. |
| `0002_create_app_role_and_grants.sql` | Creates the least-privilege `chainmcp_app` role (`NOBYPASSRLS`), grants DML only inside `chain_mcp`, and restricts `schema_migrations` to the migrator role.           |
| `0003_tenant_isolation_rls.sql`       | Replaces permissive policies with tenant-membership RLS functions keyed to `app.current_user_id`.                                                                      |
| `0004_tenant_members_and_invites.sql` | Adds member email snapshots, `tenant_invites` (hashed tokens), admin/owner policies, and atomic `accept_tenant_invite`.                                                |
| `0005_audit_events.sql`               | Adds append-only `chain_mcp.audit_events` with RLS, SELECT/INSERT-only grants, and tenant/user indexes.                                                                |

`apps/api/scripts/migrate.mjs` and `apps/api/scripts/db-client.mjs` audit
result: the production-runtime check in `db-client.mjs` now also treats
`VERCEL=yes` as production, matching `isProductionEnv` in
`apps/api/src/config.ts`, so the scripts refuse the public default
`APP_DB_PASSWORD` on every production/Vercel spelling. The regression test is
in `apps/api/tests/env-and-migrations.test.ts`.

### Docker artifacts

- `apps/api/Dockerfile` — multi-stage `node:22-alpine` build; pnpm 11 via
  corepack; deploys production dependencies with `pnpm deploy`; final runner
  runs as non-root `node`, sets `NODE_ENV=production`, `HOST=0.0.0.0`,
  `PORT=4000`, copies `dist`, `migrations`, `scripts`, and `public`, exposes
  port `4000`, and health-checks
  `http://127.0.0.1:${PORT:-4000}/api/v1/health/live`.
- `apps/web/Dockerfile` — multi-stage Next.js standalone build; non-root
  `node`; exposes port `3000`; health-checks `/`; accepts `NEXT_PUBLIC_*` build
  args because Next.js inlines them and evaluates `rewrites()` at build time.
- `compose.yaml` — services `postgres` (`postgres:17.12-alpine`), `redis`
  (`redis:7-alpine`), `migrate` (one-shot API image with
  `entrypoint: ["node", "scripts/migrate.mjs"]`), `api` (port 4000), and `web`
  (port 3000). All published host ports bind `127.0.0.1` by default. `api`
  waits for healthy Postgres/Redis and successful `migrate`; `web` waits for a
  healthy `api`. Both app services keep optional app-local `.env*` files out of
  the image and pass runtime env explicitly.

### Vercel artifacts

- `apps/api/vercel.json` — `framework: null`;
  `buildCommand: pnpm --filter @chainmcp/api... build`; no explicit
  `installCommand`, so Vercel uses its pnpm workspace default install;
  `outputDirectory: public`; function `api/index.mjs` with
  `includeFiles: dist/**`, `maxDuration: 60`, `memory: 1024`; all routes rewrite
  to `/api/index`. `git.deploymentEnabled` is `false` for `*` and `**`, and
  `true` only for `main`, `master`, and `staging`.
- `apps/web/vercel.json` — `framework: nextjs`;
  `installCommand: pnpm install --filter @chainmcp/web...`; Build Command uses
  the Next.js framework default (`next build`); same `git.deploymentEnabled`
  branch policy.

### Render and Railway artifacts

- `render.yaml` — one Render web service `chainmcp-api`, `runtime: docker`,
  `plan: free`, `branch: staging`, `dockerfilePath: ./apps/api/Dockerfile`,
  `dockerContext: .`, `healthCheckPath: /api/v1/health/live`.
- `railway.json` — Dockerfile builder at `apps/api/Dockerfile`; health check
  `/api/v1/health/live` with a 60s timeout; restart on failure up to 3 times.
  No start command is configured, so Railway uses the Dockerfile
  `CMD ["node", "dist/server.js"]`.

## 2. Prerequisites and Environment Variables

Required platform prerequisites:

- Node.js `>=22.13` and pnpm `11.0.0` for local/CLI commands.
- A Supabase project for Auth (`SUPABASE_URL` or explicit
  `SUPABASE_JWKS_URI` + `SUPABASE_JWT_ISSUER`) and a PostgreSQL database
  reachable over TLS.
- Two database connection strings:
  - **Owner/migration URL** (`MIGRATION_DATABASE_URL` or `DIRECT_URL`): a
    direct connection or session pooler, **not** the transaction pooler on port
    `6543`, because migrations take a session advisory lock and create/alter
    roles and schemas.
  - **Runtime URL** (`DATABASE_URL`): the least-privilege `chainmcp_app` role;
    a transaction pooler is acceptable for `apps/api` traffic.
- A strong `APP_DB_PASSWORD` (never the public `chainmcp_app` default in
  production). `NODE_ENV=production`, `VERCEL=1/true/yes` all reject the
  default in the migration/password scripts, and the API refuses to boot if
  `DATABASE_URL` still embeds it.
- Optional Redis (`REDIS_URL`) for the readiness check; otherwise `/api/v1/health`
  reports `redis: "not_configured"`.

### `apps/api` environment variables (`apps/api/src/config.ts`)

`HOST` and `PORT` are read by `apps/api/src/server.ts`; the migration script
variables are read by `apps/api/scripts/*.mjs`. `VERCEL` is injected by the
Vercel platform and is listed here so this table matches every variable
`apps/api/src/config.ts` checks.

| Variable                           | Required / default                                    | Notes                                                                                                            |
| ---------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                         | optional; unset                                       | `production` enables production checks; Docker image sets `production`.                                          |
| `VERCEL`                           | platform-provided; unset locally                      | `1`/`true`/`yes` enable production checks (including default-password rejection) and default `TRUST_PROXY=true`. |
| `PROJECT_NAME`                     | optional; `chain-mcp`                                 | Shown in logs and OpenAPI info metadata.                                                                         |
| `VERSION`                          | optional; `0.2.0`                                     | Shown in logs and OpenAPI info metadata.                                                                         |
| `HOST`                             | optional; `127.0.0.1` (Docker sets `0.0.0.0`)         | Bind address for `dist/server.js`; Compose, Render, and Railway run on `0.0.0.0`.                                |
| `PORT`                             | optional; `4000`                                      | Listen port. Platforms that inject `PORT` override the Dockerfile default.                                       |
| `SUPABASE_URL`                     | prod requires this or `SUPABASE_JWKS_URI` + issuer    | Derives JWKS/issuer for Supabase JWT verification.                                                               |
| `SUPABASE_JWKS_URI`                | optional; requires `SUPABASE_JWT_ISSUER` without URL  | Explicit JWKS endpoint.                                                                                          |
| `SUPABASE_JWT_ISSUER`              | required with `SUPABASE_JWKS_URI` alone               | Token issuer validation.                                                                                         |
| `SUPABASE_JWT_AUDIENCE`            | optional; `authenticated`                             | Expected JWT audience.                                                                                           |
| `DATABASE_URL`                     | required in production; fallback in dev               | Runtime connection using `chainmcp_app`. Production never falls back to `DIRECT_URL`.                            |
| `DIRECT_URL`                       | migration fallback; not allowed as prod runtime alone | Owner/session connection used by `db:migrate` when `MIGRATION_DATABASE_URL` is unset.                            |
| `MIGRATION_DATABASE_URL`           | script-only; highest migration precedence             | Owner direct/session URL for `db:migrate`/`db:status`/`db:set-role-password`.                                    |
| `APP_DB_ROLE`                      | optional; `chainmcp_app`                              | Simple PostgreSQL identifier; runtime/script role configured by migrations.                                      |
| `APP_DB_PASSWORD`                  | script-only; required for password rotation           | Applied to `APP_DB_ROLE` by `db:migrate`/`db:set-role-password`; rejected if default in production.              |
| `DATABASE_SSL`                     | optional; inferred from URL host/`sslmode`            | `true`/`false`/`1`/`0`; set `true` for Supabase. URL SSL params are stripped so explicit SSL config wins.        |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | optional; `true`                                      | Set `false` only for controlled diagnostics; keep `true` in production.                                          |
| `DATABASE_SSL_ROOT_CERT`           | optional                                              | Inline PEM (recommended on Vercel) or filesystem path inside container (Docker/Render/Railway).                  |
| `DATABASE_POOL_MAX`                | optional; `2` (integer `1`–`20`)                      | Keep `1`–`2` on serverless platforms.                                                                            |
| `DATABASE_CONNECTION_TIMEOUT_MS`   | optional; `8000` (integer `1`–`60000`)                | Pool connection timeout.                                                                                         |
| `DATABASE_IDLE_TIMEOUT_MS`         | optional; `10000` (integer `1`–`300000`)              | Pool idle timeout.                                                                                               |
| `MIGRATION_LOCK_TIMEOUT`           | script-only; `5s` when unset                          | PostgreSQL `lock_timeout` used while acquiring the migration advisory lock.                                      |
| `REDIS_URL`                        | optional                                              | Enables Redis check in `/api/v1/health`; unset reports `not_configured`.                                         |
| `ALLOWED_ORIGINS`                  | optional; empty = CORS disabled                       | Comma-separated exact browser origins, no wildcard. Include every web/preview origin.                            |
| `TRUST_PROXY`                      | optional; `true` on Vercel, `false` elsewhere         | Trust `X-Forwarded-For` behind a proxy; set `true` explicitly on Render/Railway/self-hosted reverse proxies.     |
| `CHAINMCP_GENERATOR_VERSION`       | optional                                              | Pins `@chainmcp/*` version written into exported server zips; otherwise read from CLI manifest.                  |
| `ENABLE_API_DOCS`                  | optional; enabled when not production                 | Exposes Swagger UI at `/docs`. Render blueprint explicitly sets `false`.                                         |

`apps/api/.env.example` also lists `SUPABASE_PUBLISHABLE_KEY`; it is a Supabase
web/client key and is not read by `apps/api/src/config.ts`.

### `apps/web` variables (`apps/web/.env.example` and `apps/web/src/lib/env.ts`)

All `NEXT_PUBLIC_*` values are inlined at build time, so pass them as Docker
build args, Vercel project env vars, or rebuild after changing them.

| Variable                               | Required / default                                                            | Notes                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             | required for Auth                                                             | Supabase project URL.                                                                        |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | required for Auth (or anon fallback)                                          | Supabase publishable key.                                                                    |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`        | legacy fallback                                                               | Used when the publishable key is unset.                                                      |
| `NEXT_PUBLIC_SUPABASE_COOKIE_NAME`     | optional; `sb-chain-mcp-auth-token`                                           | App-specific auth cookie name for shared Supabase projects.                                  |
| `NEXT_PUBLIC_API_URL`                  | optional; `http://127.0.0.1:4000` locally, `http://api:4000` in Compose build | API origin used by `/api/*` rewrites or direct browser calls.                                |
| `NEXT_PUBLIC_API_PROXY`                | optional; proxy enabled unless `"false"`                                      | When enabled, Next.js proxies `/api/*` to `NEXT_PUBLIC_API_URL`.                             |
| `NEXT_PUBLIC_SENTRY_DSN`               | optional                                                                      | Client/server Sentry DSN; not listed in `.env.example` and not currently a Docker build arg. |

The web origin (including preview origins you want usable) must also be listed
in the API's `ALLOWED_ORIGINS` because browsers send `Origin` even through
Next.js rewrites. Add Supabase Auth Site URL/Redirect URLs for the web domains
with `/auth/callback`.

## 3. Migration Commands and Verification

Run migrations against the owner/session connection before deploying a new
`apps/api` build. The migrator is idempotent, serialized by a session advisory
lock, and checksums every applied file.

From the repository root:

```bash
# Read-only status: lists APPLIED / PENDING / DRIFT! and exits 1 on drift
pnpm db:status

# Apply all pending migrations (0001..0005, then any new numbered files)
pnpm db:migrate

# Apply incrementally up to a specific migration (pnpm forwards the -- separator)
pnpm --filter @chainmcp/api db:migrate -- --to=0002

# Rotate the runtime role password without rerunning migrations
pnpm db:set-role-password
```

Targeted/remote invocations use explicit env so local `.env*` files cannot
override them:

```bash
MIGRATION_DATABASE_URL='postgresql://postgres:<password>@<direct-host>:5432/postgres' \
DIRECT_URL='postgresql://postgres:<password>@<direct-host>:5432/postgres' \
APP_DB_ROLE=chainmcp_app \
APP_DB_PASSWORD='<strong-app-password>' \
DATABASE_SSL=true \
DATABASE_SSL_REJECT_UNAUTHORIZED=true \
NODE_ENV=production \
pnpm --filter @chainmcp/api db:status

MIGRATION_DATABASE_URL='postgresql://postgres:<password>@<direct-host>:5432/postgres' \
DIRECT_URL='postgresql://postgres:<password>@<direct-host>:5432/postgres' \
APP_DB_ROLE=chainmcp_app \
APP_DB_PASSWORD='<strong-app-password>' \
DATABASE_SSL=true \
DATABASE_SSL_REJECT_UNAUTHORIZED=true \
DATABASE_SSL_ROOT_CERT='<inline PEM or path to Supabase root CA>' \
NODE_ENV=production \
pnpm --filter @chainmcp/api db:migrate
```

Notes:

- `db:migrate` creates/configures `chainmcp_app` and applies
  `APP_DB_PASSWORD` at the end (unless `APP_DB_ROLE=postgres`, which skips
  rotation). Update `DATABASE_URL` to use the same strong password.
- Never edit `0001`–`0005` once applied. Migration checksums are stored in
  `chain_mcp.schema_migrations`; drift fails both `db:status` and `db:migrate`.
- `db:migrate` and `db:set-role-password` refuse the default password when
  `NODE_ENV=production` or `VERCEL` is `1`/`true`/`yes`.

## 4. Docker Compose Runbook

### Local setup

```bash
# Compose interpolation (ports, Postgres creds, APP_DB_PASSWORD) reads root .env
cp compose.env.example .env
# App runtime settings / Next.js build-time public env
cp apps/api/.env.example apps/api/.env.local
cp apps/web/.env.example apps/web/.env.local
```

Edit the files: set `SUPABASE_URL` (and key/URLs for web),
`ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000`, and any strong
local `APP_DB_PASSWORD` in both root `.env` (so Compose interpolates the same
password into `migrate` and the API's `DATABASE_URL`) and
`apps/api/.env.local` when running `pnpm dev:api` outside Compose.
`compose.yaml` also loads `apps/api/.env.development` and
`apps/api/.env.local` into `api` via `env_file`, but overrides DB/Redis URLs
with the Compose network (`postgres:5432`, `redis:6379`) and sets
`HOST=0.0.0.0`, `PORT=4000`. `web` receives `NEXT_PUBLIC_*` as build args;
pass the web env file at build time so Next.js inlines them and bakes the
`http://api:4000` proxy rewrite.

### Start and verify

```bash
# Start Postgres + Redis, then run the one-shot migrate service
pnpm dev:infra

# Build and start api + web. The first --env-file supplies Compose
# interpolation; the second supplies NEXT_PUBLIC_* build args to web.
docker compose --env-file .env --env-file apps/web/.env.local up --build -d --wait

# Check service state and logs
docker compose ps
docker compose logs --tail=100 migrate api web

# Dependency-free liveness probe (always 200 while the process is up)
curl -fsS http://127.0.0.1:4000/api/v1/health/live

# Dependency/readiness probe (200 with checks, or 503 when a dependency fails)
curl -i http://127.0.0.1:4000/api/v1/health

# Web root from the standalone container
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/

# Migration status through the Compose migrate service
pnpm dev:db:status

# Equivalent host-side migration status/apply using apps/api/.env.local
pnpm db:status
pnpm db:migrate

# Stop services; add -v only to reset local volumes after checksum drift
docker compose down
```

Expected `/api/v1/health/live` body:

```json
{ "ok": true, "service": "chainmcp-api" }
```

Expected `/api/v1/health` body when healthy:

```json
{
  "ok": true,
  "service": "chainmcp-api",
  "checks": {
    "database": "ok",
    "redis": "ok",
    "supabaseAuth": "configured"
  }
}
```

Notes:

- `api` becomes healthy only when `/api/v1/health/live` succeeds; `web` waits
  for `api` to become healthy. Both app containers run as the non-root `node`
  user.
- Host ports are loopback-only by default; override `API_PORT`, `WEB_PORT`,
  `POSTGRES_PORT`, or `REDIS_PORT` if needed.
- If `apps/api/.env*` is absent, `ALLOWED_ORIGINS` is empty and browser calls
  from `http://localhost:3000` fail with `403 ORIGIN_FORBIDDEN`.
- If an older edited migration caused checksum drift locally, reset local data
  with `docker compose down -v` before rerunning `pnpm dev:infra`.

## 5. Vercel Runbook

`apps/api` and `apps/web` are separate Vercel projects whose Root Directory is
set to that app. Both restrict Git-triggered deployments to `main`, `master`,
and `staging` via `git.deploymentEnabled`; Vercel only honors that setting for
a repository-connected project, and CLI deployments ignore it. Set the
project's Production Branch to `master` in Vercel settings.

### `apps/api` (control-plane API)

Project settings matching `apps/api/vercel.json`:

- **Root Directory:** `apps/api`
- **Framework:** none (`framework: null`)
- **Install Command:** Vercel default pnpm workspace install (none configured)
- **Build Command:** `pnpm --filter @chainmcp/api... build`
- **Output Directory:** `public`
- **Function:** `api/index.mjs` (delegates to `dist/vercel.js`), with
  `includeFiles: "dist/**"`, `maxDuration: 60`, `memory: 1024`
- **Rewrite:** `/(.*)` → `/api/index`

Runtime environment variables per Vercel environment (Production for
`master`/`main`, Preview for `staging`/PRs, Development for `vercel dev`):
`SUPABASE_URL` or (`SUPABASE_JWKS_URI` + `SUPABASE_JWT_ISSUER`), `DATABASE_URL`
(required in production, `chainmcp_app` role; the transaction pooler is
acceptable), `DATABASE_SSL=true`, `DATABASE_POOL_MAX=1` or `2`, inline PEM in
`DATABASE_SSL_ROOT_CERT` (or set `DATABASE_SSL_REJECT_UNAUTHORIZED=false` only
for controlled debugging), `ALLOWED_ORIGINS`, optional `REDIS_URL`, optional
`CHAINMCP_GENERATOR_VERSION`. `TRUST_PROXY` defaults to `true` on Vercel.
`MIGRATION_DATABASE_URL` and `APP_DB_PASSWORD` are script-only migration
variables and are not read by `apps/api/src/config.ts`. `DIRECT_URL` is only a
development runtime fallback; production requires `DATABASE_URL`, so keep the
owner connection URL in CI or on your workstation rather than adding it to the
Vercel runtime environment.

Deploy steps (manual; requires Vercel credentials):

```bash
pnpm --filter @chainmcp/api build
cd apps/api
vercel link
vercel env add DATABASE_URL production
vercel env add SUPABASE_URL production
vercel env add DATABASE_SSL production
vercel env add DATABASE_SSL_ROOT_CERT production
vercel env add ALLOWED_ORIGINS production
# ...add remaining runtime env vars for production/preview/development
vercel --prod
```

Run migrations against the same database before promoting a deployment, using
the owner direct/session URL as shown in section 3 (never the port `6543`
transaction pooler):

```bash
pnpm db:status
pnpm db:migrate
```

After deploy, verify the public API domain:

```bash
curl -fsS https://<api-domain>/api/v1/health/live
curl -i https://<api-domain>/api/v1/health
```

`/api/v1/health` on Vercel checks Postgres and reports `redis: "not_configured"`
unless `REDIS_URL` is set; `supabaseAuth` is `configured` when
`SUPABASE_URL` or `SUPABASE_JWKS_URI` is set.

### `apps/web` (Next.js control plane)

Project settings matching `apps/web/vercel.json`:

- **Root Directory:** `apps/web`
- **Framework:** Next.js
- **Install Command:** `pnpm install --filter @chainmcp/web...`
- **Build Command:** framework default (`next build`)

Set per environment: `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or
`NEXT_PUBLIC_SUPABASE_ANON_KEY`), `NEXT_PUBLIC_API_URL` (the deployed
`apps/api` origin), `NEXT_PUBLIC_API_PROXY` (`true` by default; set `false` to
call the API directly), optional `NEXT_PUBLIC_SUPABASE_COOKIE_NAME`, optional
`NEXT_PUBLIC_SENTRY_DSN`. Because `NEXT_PUBLIC_*` values are inlined at build
time, redeploy after changing them. Add the production web domain (and any
preview domains) to the API's `ALLOWED_ORIGINS` and to Supabase Auth Site
URL/Redirect URLs with `/auth/callback`.

Verify after deploy:

```bash
curl -fsS -o /dev/null -w '%{http_code}\n' https://<web-domain>/
# Only when NEXT_PUBLIC_API_PROXY is enabled (Next.js rewrites /api/*):
curl -fsS https://<web-domain>/api/v1/health/live
curl -i https://<web-domain>/api/v1/health
```

## 6. Render Free Runbook (`render.yaml`)

`render.yaml` defines one Blueprint web service:

- Name `chainmcp-api`, runtime Docker, plan `free`, branch `staging`
- Dockerfile `./apps/api/Dockerfile`, build context `.`
- Health check path `/api/v1/health/live`
- Fixed env vars: `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4000`,
  `PROJECT_NAME=chain-mcp`, `APP_DB_ROLE=chainmcp_app`, `DATABASE_SSL=true`,
  `DATABASE_SSL_REJECT_UNAUTHORIZED=true`, `DATABASE_POOL_MAX=2`,
  `DATABASE_CONNECTION_TIMEOUT_MS=8000`, `DATABASE_IDLE_TIMEOUT_MS=10000`,
  `SUPABASE_JWT_AUDIENCE=authenticated`, `TRUST_PROXY=true`,
  `ENABLE_API_DOCS=false`
- Secrets marked `sync: false` (set in the Render dashboard prompt):
  `DATABASE_URL`, `DIRECT_URL`, `MIGRATION_DATABASE_URL`, `APP_DB_PASSWORD`,
  `DATABASE_SSL_ROOT_CERT`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
  `SUPABASE_JWKS_URI`, `SUPABASE_JWT_ISSUER`, `REDIS_URL`, `ALLOWED_ORIGINS`,
  `CHAINMCP_GENERATOR_VERSION`

Notes:

- The API container binds `0.0.0.0:4000` (the Dockerfile default and the
  Blueprint's explicit `PORT`). `healthCheckPath` is the dependency-free
  `/api/v1/health/live` so Render does not restart the service during a
  transient database/Redis outage.
- `SUPABASE_PUBLISHABLE_KEY` is present in the Blueprint for parity with
  `apps/api/.env.example` but is not read by `apps/api/src/config.ts`.
- No pre-deploy migration command is configured in `render.yaml`. Run
  migrations manually against the owner/session database URL before the first
  deploy and after adding migrations (section 3). Render's free web plan also
  spins down idle instances, so the first request can cold-start.
- `DATABASE_SSL_ROOT_CERT` should be the Supabase root CA; use inline PEM or a
  path available in the container. `ALLOWED_ORIGINS` must include the deployed
  web origin(s).

Deploy/verify (manual; requires Render account/repository access):

1. In Render, choose **New > Blueprint** and select this repository
   (`render.yaml` at the root). Confirm branch `staging` and the `free` plan.
2. Provide values for every `sync: false` env var in the dashboard; use the
   runtime `chainmcp_app` URL for `DATABASE_URL` and the owner direct/session
   URL for `DIRECT_URL`/`MIGRATION_DATABASE_URL`.
3. Run `pnpm db:status` and `pnpm db:migrate` from a workstation/CI with the
   same owner URL and `APP_DB_PASSWORD` (section 3).
4. Deploy and verify:

```bash
curl -fsS https://<render-service>.onrender.com/api/v1/health/live
curl -i https://<render-service>.onrender.com/api/v1/health
```

Expected live body: `{"ok":true,"service":"chainmcp-api"}`. The health endpoint
reports database/Redis/Supabase checks and returns `503` if Postgres (or a
configured Redis) is unreachable.

## 7. Railway Runbook (`railway.json`)

`railway.json` configures:

- Builder: `DOCKERFILE` at `apps/api/Dockerfile` (repository root context)
- Deploy health check: `/api/v1/health/live`, 60s timeout
- Restart policy: `ON_FAILURE`, max 3 retries
- Start command: none (Dockerfile `CMD ["node", "dist/server.js"]`; the image
  sets `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4000` and honors a
  Railway-injected `PORT`)

Set service variables matching section 2 (at minimum `DATABASE_URL` with the
`chainmcp_app` runtime role, `DIRECT_URL` or `MIGRATION_DATABASE_URL` with the
owner/session URL, strong `APP_DB_PASSWORD`, `SUPABASE_URL` or
`SUPABASE_JWKS_URI` + `SUPABASE_JWT_ISSUER`, `ALLOWED_ORIGINS`,
`DATABASE_SSL_ROOT_CERT`, and `TRUST_PROXY=true` behind Railway's proxy; set
`DATABASE_POOL_MAX` low, e.g. `2`, and `ENABLE_API_DOCS=false` for production).
`DATABASE_SSL=true` and `DATABASE_SSL_REJECT_UNAUTHORIZED=true` are recommended.

Deploy and migrate (manual; requires Railway credentials):

```bash
railway login
railway link   # or: railway init
railway variables --set NODE_ENV=production --set HOST=0.0.0.0
# Set remaining variables/secret values in the Railway dashboard or via CLI
railway up
railway domain

# Run migrations with the linked service's variables (local repo checkout)
railway run pnpm --filter @chainmcp/api db:status
railway run pnpm --filter @chainmcp/api db:migrate
```

Alternatively, run the migrator inside the deployed container (the image copies
`scripts/` and `migrations/` to `/app`). Open a shell with `railway ssh` and run
the migrator there:

```bash
railway ssh
# Inside the container:
node scripts/migrate.mjs --status
node scripts/migrate.mjs
```

Verify the Railway public domain:

```bash
curl -fsS https://<railway-domain>/api/v1/health/live
curl -i https://<railway-domain>/api/v1/health
```

`railway run` executes locally with the service's environment variables, so it
needs a local checkout with dependencies installed; `railway ssh` runs inside
the container and needs the owner migration variables present on the service.

## 8. Manual Checks Required Outside This Environment

The following checks were **not** executed in this audit run and still require
manual execution with account credentials or a running Docker daemon and
dedicated Postgres/Redis instances:

- **Docker builds and Compose runtime:** `docker compose config -q` validated
  the Compose file statically, but `docker compose build/up`, container
  healthcheck transitions, non-root container smoke tests, and the `migrate`
  service were not executed. Run section 4 on a host with Docker running and
  free `5432`/`6379` host ports (override `POSTGRES_PORT`/`REDIS_PORT` if a
  sibling stack uses the defaults).
- **Live database migrations and health endpoints:** no dedicated ChainMcp
  Postgres/Redis was configured and `CHAINMCP_TEST_POSTGRES_URL` was unset, so
  `pnpm db:status`, `pnpm db:migrate`, and the PostgreSQL integration tests in
  `apps/api/tests/postgres.integration.test.ts` were not run against a live
  ChainMcp database (the API unit suite skips them). Run section 3 against a
  disposable Postgres instance before production.
- **Cloud deployments:** Vercel (`apps/api`, `apps/web`), Render Free
  (`render.yaml`), and Railway (`railway.json`) deploys, environment variable
  provisioning, domain assignment, and cloud `curl` checks require the relevant
  account credentials and were not performed here.
- **Supabase/CORS/browser verification:** Supabase redirect URLs, shared
  cookie behavior, and `ALLOWED_ORIGINS` browser flows need real Supabase and
  deployed web origins.
