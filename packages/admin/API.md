# API Reference: @chainmcp/admin

## `@chainmcp/admin`

`@chainmcp/admin` is the self-hosted operator surface for declarative HTTP
tools. It authenticates operators with deployment-issued bearer tokens, scopes
them to tenants, validates and statically previews descriptor sets, persists
revision history, and publishes through `DynamicGateway.publishContract()`. It
performs no upstream request itself, evaluates no descriptor code, and never
receives or returns credential values. See `docs/declarative-admin.md`, ADR
0029, and ADR 0030.

### `DeclarativeAdmin`

```ts
export class DeclarativeAdmin {
  constructor(options: DeclarativeAdminOptions);
  /** Web-standard handler; never throws. */
  handle(request: Request): Promise<Response>;
  /** Republish persisted active revisions; reports failures instead of throwing. */
  restore(): Promise<DeclarativeAdminRestoreResult>;
  /** `memory`, `file`, or a custom adapter name. */
  readonly storeKind: string;
}

export function createDeclarativeAdmin(
  options: DeclarativeAdminOptions,
): DeclarativeAdmin;

export interface DeclarativeAdminOptions {
  gateway: DynamicGateway;
  tokens: readonly DeclarativeAdminToken[];
  contracts?: readonly DeclarativeAdminContractBinding[];
  repository?: DescriptorRevisionStore; // default in-memory
  maxRequestBytes?: number; // default 1 MiB, maximum 10 MiB
  transport?: UpstreamTransport; // default executor fetch transport
  resolveHost?: HostResolver; // default system DNS
  logger?: Logger;
  auditSink?: DeclarativeAdminAuditSink;
  now?: () => number;
}

export interface DeclarativeAdminToken {
  id: string; // non-secret, unique, used in audit records
  token: string; // minimum 16 characters; never logged or returned
  tenants: readonly string[] | "*";
}

export interface DeclarativeAdminContractBinding {
  tenantId: string;
  contractName: string;
  destinationPolicy: ContractDestinationPolicy;
  authSchemes?: DeclarativeAuthSchemeMap;
  credentialProvider?: UpstreamCredentialProvider;
  limits?: ContractLimits;
  transport?: UpstreamTransport; // overrides the admin-wide transport
  resolveHost?: HostResolver; // overrides the admin-wide resolver
}
```

`transport` and `resolveHost` are resolved independently: a binding that sets
only one uses the admin-wide value for the other. The constructor rejects an
empty token set, short or duplicate tokens, invalid tenant scopes, invalid or
duplicate bindings, and out-of-range body limits.
`handle()` maps failures to JSON `{ error: { code, message, issues? } }`
responses and audits rejected requests. Construction never validates the
destination policy against DNS; publication does.

### Error codes

Failures are returned as `{ "error": { "code", "message", "issues?" } }`.
`issues` appears only for descriptor validation and holds field locations, never
values. A `405` also carries an `Allow` header with the route's methods.

| Code                           | Status          | Raised when                                                                                                                                       |
| ------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_AUTH_REQUIRED`          | 401             | No `Authorization` header.                                                                                                                        |
| `ADMIN_AUTH_INVALID`           | 401             | Header is not `Bearer <token>`, or the token matches no configured token.                                                                         |
| `ADMIN_TENANT_FORBIDDEN`       | 403             | The token is not scoped to the tenant in the path; checked before any binding lookup.                                                             |
| `ADMIN_ORIGIN_FORBIDDEN`       | 403             | The HTTP server rejected a disallowed `Host`, a cross-origin `Origin`, or a cross-site `Sec-Fetch-Site`.                                          |
| `ADMIN_ROUTE_NOT_FOUND`        | 404             | No route matches the method and path.                                                                                                             |
| `ADMIN_METHOD_NOT_ALLOWED`     | 405             | The route exists but not for this method.                                                                                                         |
| `ADMIN_CONTRACT_UNKNOWN`       | 404             | The token may see the tenant, but no binding exists for the tenant/contract pair.                                                                 |
| `ADMIN_REQUEST_INVALID`        | 400             | Malformed path encoding, non-integer `Content-Length`, empty body, invalid JSON, or a bad request shape.                                          |
| `ADMIN_REQUEST_TOO_LARGE`      | 413             | Declared or streamed body exceeds `maxRequestBytes`.                                                                                              |
| `ADMIN_MEDIA_TYPE_UNSUPPORTED` | 415             | Missing or non-JSON `Content-Type` on a body route.                                                                                               |
| `ADMIN_DESCRIPTOR_INVALID`     | 422             | Descriptors fail validation, or a stored revision no longer validates under the current binding.                                                  |
| `ADMIN_PUBLISH_CONFLICT`       | 409             | The gateway reports `REVISION_CONFLICT`, `POLICY_VIOLATION`, `TENANT_MISMATCH`, or `INVALID_REVISION_STATE`.                                      |
| `ADMIN_PUBLISH_FAILED`         | 400/404/422/500 | The gateway rejects `DESTINATION_INVALID` (400), reports any other not-found failure (404), fails compilation (422), or fails unexpectedly (500). |
| `ADMIN_REVISION_UNKNOWN`       | 404             | A revision id given to a route or to rollback is not in the store.                                                                                |
| `ADMIN_REVISION_CONFLICT`      | 409             | The revision is `active` or not `superseded`, so it cannot be rolled back to.                                                                     |
| `ADMIN_BUNDLE_UNKNOWN`         | 404             | No bundle with that id exists for the tenant.                                                                                                     |
| `ADMIN_BUNDLE_NOT_ACTIVE`      | 409             | The bundle has no active revision (draft/proposal/rejected/disabled), so its MCP endpoint and tool test fail closed.                              |
| `ADMIN_SPEC_INVALID`           | 422             | Strict (or requested permissive) OpenAPI compilation failed; compiler `diagnostics` are returned verbatim at the top level.                       |
| `ADMIN_SPEC_FETCH_FAILED`      | 400             | A spec URL was rejected, unfetchable, oversized, or outside the bound contract's destination policy.                                              |
| `ADMIN_STORE_FAILURE`          | 500/413         | Storage I/O, corruption, or a failed write; `STORE_TOO_LARGE` surfaces as 413.                                                                    |
| `ADMIN_INTERNAL`               | 500             | An unexpected error outside the typed error set.                                                                                                  |

Store failures map from `DescriptorStoreError.code`: `STORE_NOT_FOUND` becomes
`ADMIN_REVISION_UNKNOWN`; `STORE_DUPLICATE`, `STORE_STATE_INVALID`, and
`STORE_LIMIT_EXCEEDED` become `ADMIN_REVISION_CONFLICT`; `STORE_IO`,
`STORE_CORRUPT`, and `STORE_TOO_LARGE` become `ADMIN_STORE_FAILURE`. Messages
are fixed per code and never include store paths or record contents.

### Routes

| Method | Path                                                                  | Purpose                                                                                                         |
| ------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| GET    | `/` and `/ui/app.js`, `/ui/app.css`                                   | Operator console                                                                                                |
| GET    | `/api/v1`                                                             | Service metadata                                                                                                |
| GET    | `/api/v1/healthz`                                                     | Liveness (unauthenticated)                                                                                      |
| GET    | `/api/v1/contracts`                                                   | Contracts visible to the token                                                                                  |
| GET    | `/api/v1/tenants/{tenant}/contracts/{contract}/tools`                 | Active tools and revisions                                                                                      |
| GET    | `/api/v1/tenants/{tenant}/contracts/{contract}/revisions`             | Revision history                                                                                                |
| GET    | `/api/v1/tenants/{tenant}/contracts/{contract}/revisions/{revision}`  | One revision                                                                                                    |
| POST   | `/api/v1/tenants/{tenant}/contracts/{contract}/validate`              | Validate descriptors                                                                                            |
| POST   | `/api/v1/tenants/{tenant}/contracts/{contract}/preview`               | Validate and lower statically                                                                                   |         | POST | `/api/v1/tenants/{tenant}/contracts/{contract}/publish` | Publish and activate a new revision |
| POST   | `/api/v1/tenants/{tenant}/contracts/{contract}/rollback`              | Republish a stored superseded revision                                                                          |
| GET    | `/api/v1/tenants/{tenant}/bundles`                                    | List curated bundles for the tenant                                                                             |
| POST   | `/api/v1/tenants/{tenant}/bundles`                                    | Publish a curated bundle                                                                                        |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}`                               | Bundle tools, destination and revision history                                                                  |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/activate`                      | Activate a bundle revision (`{ "revisionId": "rev_…" }`)                                                        |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/rollback`                      | Roll back to a bundle revision (`{ "revisionId": "rev_…" }`)                                                    |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/disable`                       | Disable the bundle (`TOOL_NOT_FOUND` on direct calls)                                                           |
| POST   | `/api/v1/tenants/{tenant}/bundles/preview`                            | Preview exact tools/list declarations and token cost                                                            |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/snippets`                      | Bundle-scoped client snippets (server name `bundle-<id>`; `transport=http` default, `sse` or `stdio` supported) |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/connect`                       | Bundle MCP URL, auth instructions, snippets, export details and self-hosted snippets                            |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/export`                        | Download self-hosted server zip (`revision`, `transport=http                                                    | stdio`) |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/mcp/test`                      | Exercise bundle `tools/list` through the scoped runtime                                                         |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/proposals`                     | List pending HITL bundle proposals                                                                              |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/proposals`                     | Create a pending bundle proposal (diff + savings in response)                                                   |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}`          | Pending proposal diff and savings                                                                               |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}/approve`  | Approve and activate a pending proposal                                                                         |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}/reject`   | Reject a pending proposal (status becomes `rejected`)                                                           |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/diff`                          | Diff two bundle revisions (`from`, `to` query params)                                                           |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/diff`                          | Preview diff of a candidate selection against the active rev                                                    |
| POST   | `/api/v1/tenants/{tenant}/bundles/{id}/refresh-pins`                  | Preview latest active source pins + refreshed definition                                                        |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/revisions/{revision}`          | One bundle revision with its editable definition                                                                |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/metrics`                       | Bundle/revision metrics (`revision`, `windowMs`, `since`, `until`, `tool`)                                      |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/telemetry`                     | Bundle/revision-filtered telemetry events                                                                       |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/insights`                      | Diagnostics, unused tools, suggestions, base/candidate definitions                                              |
| GET    | `/api/v1/tenants/{tenant}/bundles/{id}/compare`                       | Revision-vs-revision summary, deltas, and per-tool comparison                                                   |
| GET    | `/api/v1/tenants/{tenant}/sources`                                    | Persisted spec sources and revision summaries                                                                   |
| POST   | `/api/v1/tenants/{tenant}/sources`                                    | Alias for `POST .../specs`                                                                                      |
| GET    | `/api/v1/tenants/{tenant}/sources/{contract}`                         | Source detail with selected revision tools (`?revision=`)                                                       |
| GET    | `/api/v1/tenants/{tenant}/sources/{contract}/revisions`               | Source revision detail                                                                                          |
| POST   | `/api/v1/tenants/{tenant}/sources/{contract}/revisions/{id}/activate` | Activate a source revision                                                                                      |
| POST   | `/api/v1/tenants/{tenant}/sources/{contract}/rollback`                | Roll back a source revision (`{ "revisionId": "rev_…" }`)                                                       |
| POST   | `/api/v1/tenants/{tenant}/specs`                                      | Create or update an OpenAPI source revision                                                                     |

All tenant routes require `Authorization: Bearer <token>` and check the token's
tenant scope before resolving the contract binding. Bodies must be
`application/json` with a `{ "descriptors": [...] }` array. Validate and
preview return `200` or `422` with
`{ valid, tools, diagnostics: [{ index, code, message, issues }] }`. Publish
returns `201` with the revision summary, or `409` when a tool name collides
with another active contract of the same tenant.

### Curated bundles (ADR 0038)

A bundle is a named selection of tools drawn from several contracts of the
same tenant, served as the derived contract `bundle:<id>`. Bundle routes are
not bound to a contract binding: they resolve source contracts through the
gateway registry and require the token's tenant scope.

`GET .../bundles/{id}` returns the editable `definition` (`maxTools` and per-tool
`contract`, `tool`, `revisionId`, optional `name`, `prefix`, `description`,
`projection`, `cache`) alongside effective tool summaries. Each summary adds
override fields (`prefix`, `nameOverride`, `descriptionOverride`, `projection`,
`cache`) and stale-pin state (`activeSourceRevisionId`,
`latestSourceRevisionId`, `sourceOutdated`). Per-tool `sourceOutdated` is true
when the source contract's active (or latest) revision differs from the bundle's
pinned revision. Every entry in `revisions` carries its own editable
`definition` and `maxTools`, so a saved bundle can be loaded into the composer
as a new version.

### Bundle metrics and next-version insights

Telemetry events now carry `contractName`, `contractRevision`, and a derived
`bundleId`; the global `/api/v1/telemetry` and `/api/v1/telemetry/metrics`
routes accept `contract`, `revision`, and `bundle` query filters. Storage adds
these columns through additive migrations (SQLite column ensure + PostgreSQL
migration v2) and indexes them; legacy rows remain queryable with undefined
attribution.

`GET .../bundles/{id}/metrics` defaults to the active bundle revision (or
`revision=all`), returns summary/by-tool/time-series metrics from
`computeTelemetryMetrics`, lists active-revision tools with zero calls in
`unusedTools`, and reports `lastUsedByTool`. `GET .../telemetry` returns
redacted events for the selected revision/window/status with pagination.
`GET .../bundles/{id}/insights` builds descriptors from the selected revision's
bundled tools (using the source revision operation methods, conservatively
treating unknown methods as mutations), runs
`analyzeTelemetryDiagnostics`, adds `remove_unused_tool` suggestions, and maps
projection/cache/timeout/error hints to suggestions with evidence and optional
`apply` actions. It returns `baseDefinition`, a `candidateDefinition` with
applicable suggestions applied, `candidatePreview`, and `diff` against the
selected revision — advisory only, never an automatic publish.
`GET .../bundles/{id}/compare?from=&to=` returns per-revision summaries,
summary deltas, and per-tool comparisons (from/to/delta). All routes enforce
tenant scope; missing bundles/revisions fail closed.

### Bundle MCP serving

`startDeclarativeAdminServer` accepts `mcp: true` (or an options object with
`mountPath` and `tokens`). Studio enables it, mounting one authenticated MCP
endpoint per active bundle at `<mountPath>/{tenant}/{bundleId}` (default
`/mcp/...`) on the same port as the admin API. The endpoint uses Streamable
HTTP/SSE via `@chainmcp/server`'s handler and only exposes tools from the active
`bundle:<id>` revision through `DynamicGateway.getContractRuntime`, which
re-resolves the active revision on every call so activate/rollback/disable take
effect immediately. Tokens default to the admin bearer tokens; each verified
request is granted the scopes required by the bundle's active tools. Missing
tokens return `401`; unknown bundles return `404`; bundles without an active
revision return `409 ADMIN_BUNDLE_NOT_ACTIVE`.

`GET .../bundles/{id}/connect` derives the MCP URL from the request origin
(`${origin}/mcp/${tenant}/${bundleId}`), returns `ready`/`status`, auth
instructions (`Authorization: Bearer ${CHAINMCP_TOKEN}`), snippets generated
with `transport=http` (or `sse` when requested) and no embedded credentials,
plus an `eject --bundle` command hint. `POST .../bundles/{id}/mcp/test` calls
`tools/list` through the scoped runtime and returns `toolNames`,
`previewToolNames`, and `matchesPreview`, so the Studio panel can verify the
live surface matches the published preview.

### Self-hosted bundle export

When `bundleExporter` is supplied to `DeclarativeAdmin`,
`GET .../bundles/{id}/export?revision=<rev>&transport=http|stdio` resolves the
selected revision (default active/latest), loads every referenced source
revision's persisted OpenAPI content from the admin source store, and invokes
the exporter with the editable bundle definition, destination policy, required
scopes, tool names, and source contents. The route returns
`application/zip` with `Content-Disposition: attachment`, never reads or embeds
Studio tokens/credentials, and audits `admin_bundle_export`. Missing source
persistence fails closed with `ADMIN_BUNDLE_EXPORT_FAILED`; no exporter is
`501 ADMIN_BUNDLE_EXPORT_UNAVAILABLE`; unknown bundles/revisions are `404`.
`GET .../connect` now includes `export.downloadUrl` and `selfHosted` snippets
(with a `https://<your-domain>/mcp` placeholder and `CHAINMCP_TOKEN`
instructions) so clients can target the customer-hosted deployment.

Studio wires `createBundleZipArchive` (CLI) as the exporter. The archive
contains the standalone runtime, `descriptors.json`, manifest/compiled-tool
artifacts, `chainmcp.config.yaml` (HTTP inbound auth via the `${CHAINMCP_TOKEN}`
env key reference and allowlisted upstream hosts), materialized
`spec/sources/` OpenAPI files, `bundle.metadata.json`, Dockerfile, `.env.example`,
and README/client snippets. HTTP exports bind `0.0.0.0:3333/mcp` by default
with required bearer auth; `transport=stdio` exports omit HTTP inbound auth and
run over stdio.

`POST .../bundles/{id}/refresh-pins` resolves each existing definition tool to
its source contract's active revision (or latest when none is active), verifies
the tool still exists, and returns the refreshed `definition`, `changedPins`,
`preview`, and a `diff` against the base revision without writing anything.
Publishing the refreshed definition under the same bundle id creates the next
content-addressed revision; `GET .../diff` compares any two revisions and
`POST .../diff` previews a candidate selection against the active revision.
`POST .../refresh-pins` and the diff routes fail closed with
`ADMIN_PUBLISH_FAILED` when a pinned tool no longer exists in the newer source
revision.

Publishing a bundle (`POST /api/v1/tenants/{tenant}/bundles`):

```json
{
  "id": "agent-core",
  "maxTools": 40,
  "autoActivate": true,
  "tools": [
    { "contract": "orders", "tool": "listOrders", "prefix": "orders" },
    {
      "contract": "billing",
      "tool": "listInvoices",
      "name": "invoices",
      "description": "List invoices"
    }
  ]
}
```

Each reference accepts `contract` and `tool`, plus optional `revisionId` (pin
the source revision; default is its active revision), `name`, `prefix`
(visible name becomes `prefix__name`), `description`, `projection`
(`{ include, exclude }` field paths), and `cache` (`{ ttlSeconds }`, accepted
only when the source tool's HTTP method is provably read-only). `maxTools`
defaults to 40 and `autoActivate` to true; `autoActivate: false` publishes a
`draft` revision that is not served until activated.

The response is `201` with the bundle detail (`id`, `contractName`, `status`,
tools with their source contract/tool/revision and required scopes, the
intersected destination, the union of required scopes, and `revisions`).

Guardrails and their errors:

| Condition                                                         | Result                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------- |
| No selected tools                                                 | `BUNDLE_EMPTY` (409 `ADMIN_PUBLISH_CONFLICT`)        |
| Selection above `maxTools`                                        | `BUNDLE_TOO_LARGE` (409 `ADMIN_PUBLISH_CONFLICT`)    |
| Source contract, tool, or pinned revision missing                 | `BUNDLE_SOURCE_MISSING` (404 `ADMIN_PUBLISH_FAILED`) |
| Visible name repeats, or collides with an active contract's tool  | `TOOL_NAME_COLLISION` (409 `ADMIN_PUBLISH_CONFLICT`) |
| Bundle references another `bundle:` contract                      | `POLICY_VIOLATION` (409 `ADMIN_PUBLISH_CONFLICT`)    |
| Cross-source destination allowlist has no common host             | `DESTINATION_INVALID` (400 `ADMIN_PUBLISH_FAILED`)   |
| `cache` override on a non-read-only or unknown-method source tool | `POLICY_VIOLATION` (409 `ADMIN_PUBLISH_CONFLICT`)    |

Source destination allowlists are intersected (a bundle cannot reach a host
its sources could not), required scopes are the union, and limits take the
tightest value across sources. A rejected publish writes nothing.

Bundle detail includes `proposals` (pending candidates carrying
`metadata.proposal`) and bundle status can be `draft | proposal | active |
disabled | rejected`. `GET /api/v1/proposals` and tenant proposals include
`bundleProposals` and `bundleProposalCount` alongside contract `proposals`.
`POST .../bundles/preview` returns the exact `tools/list` declarations
(`name`, `description`, `inputSchema`), source references, intersected
destination, required scopes, source revision IDs, and
`estimatedDeclarationTokens` using the configured tokenizer. Snippets and
diffs pass through `redactConfigSecrets` where config is included.
The meta-MCP server exposes `chainmcp_list_bundles`, `chainmcp_get_bundle`,
`chainmcp_publish_bundle`, and `chainmcp_manage_bundle`.

Bundle revisions are ordinary gateway contract revisions for `bundle:<id>`:
they appear in the gateway revision store and follow the same activation,
supersede, disable and rollback lifecycle, and disabled bundle tools are absent
from `tools/list` and return `TOOL_NOT_FOUND` on direct calls.

### Spec intake (ADR 0038)

### Spec sources and revisions

`POST /api/v1/tenants/{tenant}/specs` (or `POST .../sources`) creates a spec
source when the contract is not pre-bound, provided the body supplies a
destination (`baseUrl`, optional `allowedHosts`, optional `allowInsecureHttp`).
Allowed hosts default to the base URL host. The request also accepts:

- `contract` — optional for new sources; when omitted the name is derived from
  the spec `info.title` (slugified to `[a-z0-9_-]`, 1-64 chars).
- `content` / `url` / multipart `file` — exactly one source document.
- `strict` — boolean, default `true`.
- `activate` — boolean, default `false`; when `true` the recorded revision is
  activated immediately and the response status is `"active"` (otherwise
  `"draft"`).

Every intake appends a content-addressed revision to the source record in the
`chainmcp_admin_sources` key-value namespace. `GET .../sources` lists the
catalogue for the tenant with per-revision status, tool count, source hash, and
the active revision. `GET .../sources/{contract}?revision=<id>` returns the
tools for a draft, active, or historical revision; the contract `tools` route
also accepts `?revision=` and falls back to the latest revision when no active
revision exists, so newly uploaded drafts are visible before activation.
`POST .../sources/{contract}/revisions/{id}/activate` and
`POST .../sources/{contract}/rollback` move the active pointer using gateway
revision activation, audited as `admin_source_activate` /
`admin_source_rollback`. Source revocation is not destructive: spec content for
every revision is retained so bundle revisions pinned to older source revisions
keep resolving.

When the gateway has a revision store (Studio configures one backed by the
shared storage driver), `admin.restore()` recompiles persisted source revisions,
restores the active source pointers, and re-materializes every persisted bundle
revision (including proposal metadata and active/rejected/disabled state) from
its stored definition. Sources and bundles therefore survive Studio restarts on
SQLite, PostgreSQL (17.12 locally), and Supabase. The `@chainmcp/admin` package
still never persists credential values; authentication mechanisms remain
configured outside the source record.

`POST /api/v1/tenants/{tenant}/specs` compiles an OpenAPI 3.0/3.1 document
through `@chainmcp/compiler` and records a non-active draft revision for a
contract that already has an admin binding. It never changes the active
revision: the draft is a `candidate` revision that a bundle can reference by
`revisionId`; activating it remains an explicit contract operation.

JSON request (pasted body or a URL):

```json
{ "contract": "orders", "content": "<OpenAPI YAML or JSON>" }
{ "contract": "orders", "url": "https://api.example.com/openapi.yaml" }
```

`content` and `url` are mutually exclusive. The same fields work as parts of a
`multipart/form-data` upload, where the document can be attached as a `file`
part. `strict` is optional and defaults to `true`; `"strict": false` is the
explicit permissive request. Bodies are capped by `maxRequestBytes`.

Successful intake returns `201` with `revisionId` / `gatewayRevisionId`
(the draft's gateway revision), `status: "draft"`, `source`, `sourceHash`,
`contractRevision`, `toolCount`, compact `tools` summaries (`name`,
`description`, `method`, `path`, `readOnly`, `deprecated`, `requiredScopes`),
compiler `diagnostics`, and the binding's `destination`. The summaries and
diagnostics are also stored in the revision's `metadata`.

Compilation failures return `422 ADMIN_SPEC_INVALID` with the compiler's
`diagnostics` array verbatim at the top level and write nothing. Remote URLs
are fetched with the shared spec loader: HTTPS by default, bounded size/timeout,
redirect limit, DNS pinning, metadata/private-address SSRF checks, and a
per-hop check that the URL host, scheme, and port stay inside the bound
contract's destination policy. Spec intake never executes an upstream operation
and never receives credential values.

### Persistence

```ts
export interface DeclarativeAdminOptions {
  repository?: DescriptorRevisionStore;
  transport?: UpstreamTransport;
  resolveHost?: HostResolver;
}

export interface StoredDescriptorRevision {
  revisionId: string; // dset_…
  tenantId: string;
  contractName: string;
  createdAt: number;
  status: "candidate" | "active" | "superseded" | "failed";
  toolsetHash: string;
  descriptors: readonly DeclarativeToolDescriptor[];
  toolRevisions: readonly { name: string; revision: string }[];
  gatewayRevisionId?: string;
  publishedBy?: string;
  rollbackOf?: string;
}

export interface DescriptorRevisionStore {
  readonly kind: string;
  listRevisions(
    tenantId: string,
    contractName: string,
  ): Promise<readonly StoredDescriptorRevision[]>;
  getRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<StoredDescriptorRevision | undefined>;
  getActive(
    tenantId: string,
    contractName: string,
  ): Promise<StoredDescriptorRevision | undefined>;
  createRevision(record: StoredDescriptorRevision): Promise<void>;
  activateRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
    gatewayRevisionId: string,
  ): Promise<void>;
  recordGatewayRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
    gatewayRevisionId: string,
  ): Promise<void>;
  failRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<void>;
}

export class InMemoryDescriptorRevisionStore implements DescriptorRevisionStore {
  constructor(
    records?: readonly StoredDescriptorRevision[],
    options?: { maxRevisionsPerContract?: number },
  );
}

export class FileDescriptorRevisionStore implements DescriptorRevisionStore {
  static open(options: {
    path: string;
    maxBytes?: number; // default 10 MiB, maximum 100 MiB
    maxRevisionsPerContract?: number; // default 100
  }): Promise<FileDescriptorRevisionStore>;
  readonly path: string;
}

export class StorageDescriptorRevisionStore implements DescriptorRevisionStore {
  static open(
    driverOrStoreOrOptions:
      | StorageDriver
      | KeyValueStore<readonly StoredDescriptorRevision[]>
      | StorageDescriptorRevisionStoreOptions,
    options?: DescriptorStoreOptions,
  ): Promise<StorageDescriptorRevisionStore>;
  readonly driver?: StorageDriver;
  readonly kvStore: KeyValueStore<readonly StoredDescriptorRevision[]>;
  close(): Promise<void>;
}

export interface StorageDescriptorRevisionStoreOptions extends DescriptorStoreOptions {
  readonly driver?: StorageDriver;
  readonly kvStore?: KeyValueStore<readonly StoredDescriptorRevision[]>;
  readonly namespace?: string; // default "chainmcp_revisions"
}

export function createDescriptorRevisionId(
  tenantId: string,
  contractName: string,
  toolsetHash: string,
  createdAt: number,
): string;
export function descriptorToolsetHash(
  tools: readonly { name: string; revision: string }[],
): string;
export function toStoredRevisionSummary(
  record: StoredDescriptorRevision,
): DeclarativeAdminStoredRevisionSummary;
```

Stores serialize mutations and allow at most one `active` record per
tenant/contract. `createRevision` accepts only a `candidate` whose descriptor
count matches its tool revisions and whose ids and hashes are well formed.
`activateRevision` supersedes the previous active record. `failRevision`
marks a rejected candidate. `recordGatewayRevision` updates the binding when
`restore()` republishes an already-active record.

The file store writes one versioned JSON snapshot through a `0600` temporary
file, `fsync`, and atomic rename; it validates the schema on open and enforces
byte and revision caps. It is single-writer. Stores never receive credentials
and never contact the network.

`restore()` returns:

```ts
export interface DeclarativeAdminRestoreResult {
  restored: readonly {
    tenantId;
    contractName;
    revisionId;
    gatewayRevisionId;
  }[];
  skipped: readonly {
    tenantId;
    contractName;
    revisionId;
    reason: "already_active" | "descriptors_invalid";
  }[];
  failures: readonly { tenantId; contractName; revisionId; reason: string }[];
}
```

### Publish and rollback responses

```ts
export interface DeclarativeAdminPublishedRevision extends DeclarativeAdminStoredRevisionSummary {
  sourceHash: string;
  baseUrl: string;
  allowedHosts: readonly string[];
}
```

`revisionId` is the durable admin revision (`dset_…`); `gatewayRevisionId` is
the gateway revision that serves it. Rollback republishes a stored superseded
revision as a new admin revision with `rollbackOf` set, so it survives a
restart and append-only history is preserved.

### `startDeclarativeAdminServer`

```ts
export function startDeclarativeAdminServer(
  options: DeclarativeAdminServerOptions,
): Promise<RunningDeclarativeAdminServer>;

export interface DeclarativeAdminServerOptions {
  admin: DeclarativeAdmin | DeclarativeAdminOptions;
  host?: string; // default 127.0.0.1
  port?: number; // default 3341; 0 selects an ephemeral port
  allowRemote?: boolean; // required for a non-loopback bind
  maxRequestBytes?: number;
  signal?: AbortSignal;
  logger?: Logger;
}

export interface RunningDeclarativeAdminServer {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}
```

Before the handler runs, the transport requires a valid `Host` on the bound or
loopback hostnames, rejects an `Origin` that does not equal the request's
`Host`, and rejects `Sec-Fetch-Site` values other than `same-origin` or `none`.
All responses are `no-store`; the console adds a strict CSP and serves no
inline script.

### `evaluateDescriptorSet`

```ts
export function evaluateDescriptorSet(options: {
  descriptors: readonly unknown[];
  authSchemes?: DeclarativeAuthSchemeMap;
  maxDescriptors?: number;
}): {
  evaluation: { valid; tools; diagnostics };
  preview: { valid; tools; diagnostics };
  parsed: readonly ParsedDeclarativeTool[];
};
```

Validates a non-empty descriptor set (1,000 maximum) with the deployment's
credential scheme map, reports per-descriptor diagnostics with stable codes and
issue paths, and produces the static preview. It never touches the gateway or
the network.

### Authentication helpers

```ts
export function authenticateAdminToken(
  tokens: readonly DeclarativeAdminToken[],
  authorizationHeader: string | null,
): { tokenId: string; tenants: readonly string[] | "*" };

export function assertTenantAllowed(
  principal: { tenants: readonly string[] | "*" },
  tenantId: string,
): void;

export function extractBearerToken(header: string | null): string | undefined;
```

Token comparison hashes the presented value and every candidate with SHA-256
and compares fixed-length digests in constant time. Missing credentials raise
`ADMIN_AUTH_REQUIRED`; malformed or unknown credentials raise
`ADMIN_AUTH_INVALID`; out-of-scope tenants raise `ADMIN_TENANT_FORBIDDEN`.

### Errors

```ts
export type DeclarativeAdminErrorCode =
  | "ADMIN_AUTH_REQUIRED"
  | "ADMIN_AUTH_INVALID"
  | "ADMIN_TENANT_FORBIDDEN"
  | "ADMIN_ORIGIN_FORBIDDEN"
  | "ADMIN_ROUTE_NOT_FOUND"
  | "ADMIN_METHOD_NOT_ALLOWED"
  | "ADMIN_CONTRACT_UNKNOWN"
  | "ADMIN_BUNDLE_UNKNOWN"
  | "ADMIN_SPEC_INVALID"
  | "ADMIN_SPEC_FETCH_FAILED"
  | "ADMIN_TOOL_NOT_FOUND"
  | "ADMIN_REQUEST_INVALID"
  | "ADMIN_REQUEST_TOO_LARGE"
  | "ADMIN_MEDIA_TYPE_UNSUPPORTED"
  | "ADMIN_DESCRIPTOR_INVALID"
  | "ADMIN_PUBLISH_CONFLICT"
  | "ADMIN_PUBLISH_FAILED"
  | "ADMIN_REVISION_UNKNOWN"
  | "ADMIN_REVISION_CONFLICT"
  | "ADMIN_STORE_FAILURE"
  | "ADMIN_INTERNAL";

export class DeclarativeAdminError extends Error {
  readonly code: DeclarativeAdminErrorCode;
  readonly status: number;
  readonly issues: readonly { path: string; message: string }[];
  readonly allow: readonly string[];
}
```
