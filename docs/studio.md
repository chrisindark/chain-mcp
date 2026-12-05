# Web Studio (`chainmcp studio`)

`chainmcp studio` starts the local-first operator surface: a bundled,
dependency-free web console plus the declarative admin API it talks to. It is
self-hosted, binds to loopback by default, and serves everything from the same
origin — no CDN, no build step for the UI, no hosted service.

Use it to inspect contracts and tools, curate which tools are published, test
projections against a live upstream, read telemetry and diagnostics, review
agent proposals, and copy client configuration snippets.

The command serves the bundled console at `/` and its assets under `/ui/`; the
API lives under `/api/v1`. Every API route except `GET /api/v1`,
`GET /api/v1/healthz`, and `GET /api/v1/status` requires a bearer token.

## Quick start

From a clone (see [Getting Started](./getting-started.md) for the full build):

```bash
pnpm install
pnpm build
node packages/cli/dist/bin.js studio
```

The command prints a startup banner with the console URL, bind host, storage
driver, and a bearer token, then blocks until the process is stopped:

```
┌─────────────────────────────────────────────────────────────┐
│  ChainMcp Web Studio                                        │
│  Console:   http://127.0.0.1:3341                           │
│  Host:      127.0.0.1 (loopback-only)                       │
│  Storage:   memory                                          │
│  Security:  Host / Origin protected, strict CSP             │
│  Auth:      Bearer token required                           │
└─────────────────────────────────────────────────────────────┘
```

Open the URL and paste the token into the **Connection** panel. The token is
held in page memory only: it is never written to `localStorage`, cookies, the
URL, or the page output.

After publishing, the same command is available as
`npx @chainmcp/cli studio`.

## Options

| Flag              | Default     | Meaning                                                    |
| ----------------- | ----------- | ---------------------------------------------------------- |
| `--config <path>` | discovered  | `chainmcp.config.yaml` or `gateway.config.yaml` to load    |
| `--port <n>`      | `3341`      | HTTP port                                                  |
| `--host <host>`   | `127.0.0.1` | Bind address                                               |
| `--tenant <id>`   | all tenants | Restricts the issued token's tenant scope                  |
| `--token <tok>`   | generated   | Bearer token; also read from `CHAINMCP_ADMIN_TOKEN`        |
| `--allow-remote`  | off         | Permit a non-loopback bind                                 |
| `--json`          | off         | Emit the startup information (including the token) as JSON |

A supplied token must be at least 16 characters. Without `--token` or
`CHAINMCP_ADMIN_TOKEN`, the command generates a random token for the session and
prints it once — copy it from that output.

## Configuration and storage

Without `--config`, the command looks for `gateway.config.yaml`,
`gateway.config.yml`, or `gateway.config.json` in the working directory, then
falls back to the standard `chainmcp.config.yaml` discovery used by `serve`.

From the resolved file it reads two things:

- **`storage`** — the shared `@chainmcp/storage` block (`memory` or `sqlite`
  with `path`). With no configuration, or with storage disabled, Studio runs on
  an in-memory driver, so revisions, telemetry, and curation state do not
  survive a restart.
- **Gateway contract bindings** — each `contracts[]` entry's `tenantId`,
  `name`, and `destination.baseUrl` / `allowedHosts`. These are what the tool
  list, curation, and test-firing panels operate on. A server config with no
  gateway bindings opens the console with zero contracts.

Descriptor revisions are stored through `StorageDescriptorRevisionStore`, so a
SQLite-backed Studio keeps revision history and proposals across restarts.

## Panels

- **Connection** — paste the bearer token, load the contracts the token may
  administer, and load revision history.
- **Tools & Curation** — list each contract's active tools with input schemas
  and toggle whether a tool is published. Disabled tools disappear from
  `tools/list` and fail closed with `TOOL_NOT_FOUND` if called directly.
- **Interactive Projection Playground** — test-fire a tool against its real
  upstream with caller-supplied parameters, and compare raw and projected
  output side by side with the token saving. Execution is sandboxed,
  non-cached, and still subject to the binding's destination policy.
- **Shield & OTel Observability** — request rate, cache hit ratio, error rates,
  p50/p95/p99 duration, token usage, recent invocations and OTLP spans, plus
  the automated optimization hints from `@chainmcp/analytics`. Secrets are
  redacted before display.
- **Client Export Snippets** — copy-ready configuration for Claude Desktop,
  Cursor, and the Claude Code CLI, with credentials redacted and referenced
  environment variables listed as host setup steps.
- **Agent Proposals & HITL Approval** — review agent-submitted curation,
  projection, and cache proposals with a diff and estimated savings, then
  approve (publish) or reject them.
- **Builder** — validate, preview, and publish descriptor sets against the bound
  contracts.

## Admin API

The console only calls the documented HTTP API, so the same operations are
scriptable:

| Method   | Route                                                                  | Purpose                                     |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------- |
| GET      | `/api/v1/status`                                                       | Studio and storage status (unauthenticated) |
| GET      | `/api/v1/healthz`                                                      | Liveness (unauthenticated)                  |
| GET      | `/api/v1/contracts`                                                    | Contracts visible to the token              |
| GET      | `/api/v1/telemetry`, `/api/v1/telemetry/metrics`                       | Event query and aggregates                  |
| GET      | `/api/v1/diagnostics`                                                  | Telemetry-driven optimization hints         |
| GET      | `/api/v1/export/snippets`                                              | Client snippets with credentials redacted   |
| GET      | `/api/v1/proposals`                                                    | Pending agent proposals                     |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/tools`                  | Tools, schemas, and active status           |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}`           | One tool                                    |
| PATCH    | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}`           | Enable or disable one tool                  |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}/test`      | Test-fire against upstream                  |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/curate`                 | Curate a tool set                           |
| GET/POST | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals`              | List or create agent proposals              |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}`         | One proposal with its diff                  |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}/approve` | Approve and publish the proposal            |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}/reject`  | Reject the proposal                         |

The descriptor routes (`validate`, `preview`, `publish`, `rollback`,
`revisions`) and their request shapes are documented once in
[Declarative admin](./declarative-admin.md#routes); Studio adds the telemetry,
curation, test-firing, snippet, diagnostics, and proposal routes listed above.
Tenant-scoped routes check the token's tenant scope before the binding lookup,
so a scoped token receives `403` for another tenant.

## Security posture

- **Loopback by default.** The default bind is `127.0.0.1:3341`; a non-loopback
  bind is refused unless `--allow-remote` is set. Binding to all interfaces
  disables the `Host` allowlist and emits a warning — only do that behind an
  authenticating reverse proxy.
- **Bearer tokens.** A token is either supplied (`--token` or
  `CHAINMCP_ADMIN_TOKEN`) or generated for the session and printed once at
  startup; a configured token under 16 characters is rejected. The server never
  writes a token to the revision store, telemetry, or logs — treat the printed
  token as a secret.
- **DNS rebinding.** `Host` must be the bound hostname or a loopback name.
- **Cross-site requests.** When present, `Origin` must match the request's
  `Host`, and `Sec-Fetch-Site` must be `same-origin` or `none`. Rejections
  happen at the transport before authentication.
- **CSP and caching.** The console runs under `default-src 'none'` with
  `script-src 'self'` and `frame-ancestors 'none'`; every response also sends
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and
  `Cache-Control: no-store`. There is no inline script and no remote asset.
- **Curation writes are atomic.** Toggling a tool rewrites the contract's
  `tools.exclude` list in the resolved config file through a temporary file and
  a rename, so a crash cannot leave a half-written configuration. Without a
  config file the change lives only in the revision store.
- **Snippets are redacted.** Client export goes through `@chainmcp/config`'s
  secret redaction; credentials are emitted as environment variable references,
  never as values.

## Limitations

- **Single-process storage.** Memory and SQLite drivers have no cross-process
  lock and SQLite is a single writer. Run one Studio instance per store, and do
  not point a Studio and a writing gateway at the same file without accepting
  the write contention.
- **No accounts or roles.** Authorization is a static bearer token with a
  tenant scope; there is no per-user login, session, or audit UI for reviewer
  identity beyond the token id.
- **No TLS.** HTTP only. Terminate TLS at a proxy before exposing the surface.
- **In-memory fallback.** With no `storage` configuration, state is lost on
  restart, including revisions and proposals.
- **Test-firing is real.** The playground calls the upstream through the
  binding's destination policy and credential provider; it never uses the cache
  and never writes descriptors.
- **Telemetry is what was persisted.** Dashboards and diagnostics read the
  configured `@chainmcp/storage` driver, so an empty store means empty charts —
  they do not stream directly from a running gateway.
