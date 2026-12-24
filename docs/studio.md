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

- **`storage`** — the shared `@chainmcp/storage` block (`memory`, `sqlite` with
  `path`, or `postgres` with `url` and optional `ssl`). With no configuration, or
  with storage disabled, Studio runs on an in-memory driver, so revisions,
  telemetry, and curation state do not survive a restart.
- **Gateway contract bindings** — each `contracts[]` entry's `tenantId`,
  `name`, and `destination.baseUrl` / `allowedHosts`. Configured specs are
  materialized into the source catalogue at startup when they compile.

The local development database is **PostgreSQL 17.12**; managed deployments use
**Supabase** through the same `storage.driver: postgres` block and connection
URL. Supabase requires the optional `pg` peer dependency in the runtime image
(`pnpm add pg`) and, for direct connections, `ssl: true` as appropriate for the
project's pooler URL. Example local configuration:

```yaml
storage:
  enabled: true
  driver: postgres
  url: postgres://chainmcp:${CHAINMCP_DB_PASSWORD}@127.0.0.1:5432/chainmcp
```

Descriptor revisions are stored through `StorageDescriptorRevisionStore`, spec
sources are persisted in the `chainmcp_admin_sources` key-value namespace, and
Studio records bundle revisions in a content-addressed revision registry
(`chainmcp.revisionRegistry.namespace` when enabled, otherwise
`chainmcp_studio_revisions`). On restart, Studio recompiles persisted source
specs, restores active source revisions, and re-materializes bundle revisions
so saved configurations and their editable definitions remain available.

## Bundle MCP endpoints

Studio mounts each active bundle as its own MCP server endpoint on the same
port as the console:

```
http://127.0.0.1:<port>/mcp/<tenant>/<bundleId>
```

The endpoint speaks Streamable HTTP (and the legacy SSE transport) and exposes
only the tools of that bundle's active `bundle:<id>` revision. The scoped
runtime resolves the active revision per call, so activating a new revision,
rolling back, or disabling the bundle takes effect without restarting Studio.
Requests require `Authorization: Bearer <token>` using the Studio bearer token
(or a token passed via `mcp.tokens` to `startDeclarativeAdminServer` when
embedding the server). A client holding a valid token for the tenant receives
the scopes required by the bundle's active tools (bundle-level capability);
tools still execute through the normal gateway authorization pipeline.

`GET /api/v1/tenants/{tenant}/bundles/{id}/connect` returns the exact endpoint
URL, auth instructions, `CHAINMCP_TOKEN` env setup, Claude Desktop / Cursor /
Claude Code snippets (default `transport=http`, `transport=sse` also supported),
and an `eject --bundle` command hint. Snippets never embed credentials; they
reference `${CHAINMCP_TOKEN}` and list the export step. The connect response
marks `ready` only when the bundle is active; draft, proposal, rejected, or
disabled bundles return `ready: false` with a notice, and the MCP endpoint
returns `409 ADMIN_BUNDLE_NOT_ACTIVE` until a revision is active. Unknown
bundles return `404 ADMIN_BUNDLE_UNKNOWN`. `POST
/api/v1/tenants/{tenant}/bundles/{id}/mcp/test` lists tools through the same
scoped runtime and reports whether the names match the bundle preview.

### Bundle metrics and next versions

Studio wires a `TelemetryRecordingSink` (from `@chainmcp/analytics`) into its
gateway so tool calls made through bundle MCP endpoints are persisted once into
the storage telemetry ring buffer with `contractName` (`bundle:<id>`),
`contractRevision` (the bundle revision id), and `bundleId`. No tool inputs or
outputs are copied; token counts and measurement metadata are recorded when the
Studio tokenizer is configured (approximate by default, configured
`tokenMetrics` when present). Memory storage keeps these events for the
process lifetime; SQLite/PostgreSQL (and Supabase) persist them with additive
schema migrations (`contract_name`, `contract_revision`, `bundle_id`).

Bundle endpoints:
`GET /api/v1/tenants/{tenant}/bundles/{id}/metrics?revision=<rev|all>&windowMs=...`
returns summary, per-tool metrics, time buckets, unused tools, and last-used
timestamps;
`GET .../bundles/{id}/telemetry` returns filtered events;
`GET .../bundles/{id}/insights` builds descriptors from the selected bundle
revision, runs diagnostics, adds unused-tool suggestions, and returns a
candidate editable definition plus preview/diff;
`GET .../bundles/{id}/compare?from=<a>&to=<b>` returns per-revision summaries,
deltas, and per-tool comparisons. Suggestions are advisory — Studio loads the
candidate into the existing composer/proposal flow and never auto-publishes.

The endpoint is bound to the same Host/Origin/auth protections as the console:
it rejects missing or invalid bearer tokens with `401`, and it is intended for
local Studio use.

### Self-hosted zip export

Each selected bundle revision can be downloaded as a self-hosted MCP server
archive (`GET /api/v1/tenants/{tenant}/bundles/{id}/export?revision=<rev>&transport=http|stdio`,
default `http`). The archive contains `package.json`, the standalone
`src/server.ts`/`src/tools.ts` runtime, `descriptors.json` with the curated
bundle tools and overrides, the pinned `chainmcp.manifest.json` and
`compiled-tools.json` integrity artifacts, `bundle.metadata.json`, an
admin-free `chainmcp.config.yaml`, materialized OpenAPI sources under
`spec/sources/`, `Dockerfile`, `.env.example`, and a README with deployment and
client snippets. It excludes Studio admin surfaces and contains no credentials:
HTTP exports require inbound bearer auth using the `${CHAINMCP_TOKEN}` env
reference (the token is never embedded), and upstream credentials must be added
on the host via `auth.upstream` env references. The connect response includes
`export.downloadUrl` plus `selfHosted` snippets using the
`https://<your-domain>/mcp` placeholder, and the Studio panel offers a
**Download self-hosted zip** action. The CLI `chainmcp eject --bundle` path
remains for config-backed gateway deployments; managed hosting is tracked as
P1-14.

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
  redacted before display. Event rows show their contract and revision when
  attributed.
- **Bundle Insights** — per-bundle, per-revision metrics (calls, errors, P95
  latency, tokens, cache hit ratio) over a selectable 1h/24h/7d window, unused
  tool detection, v1-vs-v2 revision comparison, and evidence-backed next-version
  suggestions (remove unused tools, apply projection/cache) that can be applied
  one at a time or all at once into the composer before review and publish.
- **Client Export Snippets** — copy-ready configuration for Claude Desktop,
  Cursor, and the Claude Code CLI, with credentials redacted and referenced
  environment variables listed as host setup steps.
- **Agent Proposals & HITL Approval** — review agent-submitted curation,
  projection, and cache proposals with a diff and estimated savings, then
  approve (publish) or reject them.
- **Builder** — validate, preview, and publish descriptor sets against the bound
  contracts.
- **Bundles** — ingest a new OpenAPI spec (file, pasted content, or URL) with a
  destination policy, activate or roll back source revisions, pick operations
  across sources, preview the exact `tools/list`, publish directly or as a HITL
  proposal, reopen a saved bundle as a new version, review revision diffs, and
  refresh stale source pins to the latest active source revision. Each saved
  bundle also exposes **Connect MCP** (endpoint URL, bearer auth instructions,
  client snippets, and self-host export details), **Download self-hosted zip**
  (standalone server archive with materialized sources and no admin surface),
  and **Test tools/list** against the live scoped runtime.

## Admin API

The console only calls the documented HTTP API, so the same operations are
scriptable:

| Method   | Route                                                                  | Purpose                                          |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| GET      | `/api/v1/status`                                                       | Studio and storage status (unauthenticated)      |
| GET      | `/api/v1/healthz`                                                      | Liveness (unauthenticated)                       |
| GET      | `/api/v1/contracts`                                                    | Contracts visible to the token                   |
| GET      | `/api/v1/telemetry`, `/api/v1/telemetry/metrics`                       | Event query and aggregates                       |
| GET      | `/api/v1/diagnostics`                                                  | Telemetry-driven optimization hints              |
| GET      | `/api/v1/export/snippets`                                              | Client snippets with credentials redacted        |
| GET      | `/api/v1/proposals`                                                    | Pending agent proposals                          |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/tools`                  | Tools, schemas, and active status                |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}`           | One tool                                         |
| PATCH    | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}`           | Enable or disable one tool                       |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/tools/{tool}/test`      | Test-fire against upstream                       |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/curate`                 | Curate a tool set                                |
| GET/POST | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals`              | List or create agent proposals                   |
| GET      | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}`         | One proposal with its diff                       |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}/approve` | Approve and publish the proposal                 |
| POST     | `/api/v1/tenants/{tenant}/contracts/{contract}/proposals/{id}/reject`  | Reject the proposal                              |
| GET      | `/api/v1/tenants/{tenant}/sources`                                     | Spec source catalogue with revisions             |
| POST     | `/api/v1/tenants/{tenant}/sources`                                     | Alias for spec intake                            |
| GET      | `/api/v1/tenants/{tenant}/sources/{contract}`                          | Source detail and selected revision tools        |
| POST     | `/api/v1/tenants/{tenant}/sources/{contract}/revisions/{id}/activate`  | Activate a source revision                       |
| POST     | `/api/v1/tenants/{tenant}/sources/{contract}/rollback`                 | Roll back a source revision (`revisionId`)       |
| POST     | `/api/v1/tenants/{tenant}/specs`                                       | Create/update an OpenAPI source revision         |
| GET/POST | `/api/v1/tenants/{tenant}/bundles/{id}/diff`                           | Diff bundle revisions or a candidate change      |
| POST     | `/api/v1/tenants/{tenant}/bundles/{id}/refresh-pins`                   | Preview latest source pins                       |
| GET      | `/api/v1/tenants/{tenant}/bundles/{id}/revisions/{revision}`           | One bundle revision with editable definition     |
| GET      | `/api/v1/tenants/{tenant}/bundles/{id}/metrics`                        | Bundle/revision metrics, unused tools, last used |
| GET      | `/api/v1/tenants/{tenant}/bundles/{id}/telemetry`                      | Bundle/revision filtered telemetry events        |
| GET      | `/api/v1/tenants/{tenant}/bundles/{id}/insights`                       | Diagnostics, suggestions, candidate definition   |
| GET      | `/api/v1/tenants/{tenant}/bundles/{id}/compare`                        | Two-revision metrics comparison and deltas       |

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

- **Concurrency by driver.** Memory and SQLite drivers have no cross-process
  lock and SQLite is a single writer. Run one Studio instance per SQLite store,
  and do not point a Studio and a writing gateway at the same file without
  accepting write contention. PostgreSQL (including Supabase) supports shared
  Studio/gateway storage; the optional `pg` peer dependency is required.
- **No accounts or roles.** Authorization is a static bearer token with a
  tenant scope; there is no per-user login, session, or audit UI for reviewer
  identity beyond the token id.
- **No TLS.** HTTP only. Terminate TLS at a proxy before exposing the surface.
- **In-memory fallback.** With no `storage` configuration, state is lost on
  restart, including revisions, sources, bundles, and proposals.
- **Test-firing is real.** The playground calls the upstream through the
  binding's destination policy and credential provider; it never uses the cache
  and never writes descriptors.
- **Telemetry is what was persisted.** Dashboards and diagnostics read the
  configured `@chainmcp/storage` driver, so an empty store means empty charts —
  they do not stream directly from a running gateway.
