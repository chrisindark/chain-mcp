# ChainMcp Roadmap

This roadmap is the historical delivery record. Active, ordered work lives in
`PRIORITIES.md`; do not add new items here.

A checkbox may be marked complete only after implementation, tests, documentation, and acceptance criteria have been verified.

## Cross-cutting acceptance criteria

These apply to every milestone that touches the relevant surface, in addition to
that milestone's own exit criteria. They exist so that repeated failure modes
are not re-argued per milestone. Deferred risks and their triggers live in
`docs/risk-register.md`.

- **Protocol conformance:** a server-mode change is exercised by an MCP client,
  and generated servers pass an Inspector conformance check, before the
  milestone is checked.
- **Determinism:** the same contract and compiler version produce byte-identical
  output, and the generation manifest records a toolset hash.
- **No blocking I/O:** request paths avoid synchronous filesystem, process, and
  network calls; the `chainmcp/no-blocking-io` lint rule enforces this over
  runtime source paths.
- **Outbound safety:** the first outbound HTTP call lands with destination
  allowlisting, private/link-local/metadata range blocking, redirect
  revalidation, and response size and time caps.
- **Bounded serialization:** response caps are enforced while producing output,
  not only after `JSON.stringify`.

## Milestone 0 — Project foundation

- [x] Establish monorepo and package boundaries (`@chainmcp/core`, `@chainmcp/config`).
- [x] Define supported Node.js (20.11+) and TypeScript (5.9) versions.
- [x] Establish lint, formatting, typecheck, build, and test commands.
- [x] Add CI, dependency scanning, and secret scanning (CI check, Inspector conformance, Dependabot, high-severity audit, Gitleaks, and dependency-review actions configured).
- [x] Document architecture, security, and contribution rules.
- [x] Select a license before public release (Apache License 2.0).

**Exit criteria:** a clean checkout installs and passes all CI checks.

## Milestone 1 — Core runtime

- [x] Define tool, context, policy, and error interfaces.
- [x] Implement in-memory tool registry and invocation pipeline.
- [x] Validate tool arguments before execution (documented JSON Schema subset).
- [x] Add injectable authorization, cache, rate-limit, and metrics interfaces.
- [x] Classify authorization and rate-limit adapter failures by invocation stage, with explicit rate-limit decisions and fail-closed untyped authorization failures.
- [x] Implement timeout rejection and cooperative `AbortSignal` propagation.
- [x] Add deterministic unit tests.

**Exit criteria:** tools can be registered, discovered, validated, and executed through the shared runtime. Verified by the deterministic core tests and workspace checks. Timeout and cancellation reject the caller and abort the per-call signal; they do not guarantee executor termination or resource release. Cache storage and concrete authorization/rate-limit policies remain injected adapters, not built-in features.

## Milestone 2 — MCP server adapter

- [x] Integrate the official TypeScript MCP SDK.
- [x] Support local stdio transport.
- [x] Add tool listing and invocation handlers.
- [x] Map runtime errors to safe MCP results.
- [x] Test SDK client/server interoperability over a linked in-memory transport pair.
- [x] Handle and test stdio EOF, abort, SIGINT/SIGTERM, peer closure, close propagation, concurrent close, and connect-failure cleanup.

**Exit criteria:** an MCP client can discover and call a test tool end to end. Verified through the SDK client over a linked transport pair. The adapter returns JSON results as text, enforces response size limits using bounded streaming serialization (`stringifyBounded`) against a configurable cap (1 MB default, 100 MB maximum) aborting mid-traversal without unbounded memory buffering, maps safe runtime errors into MCP error results, and requires trusted context construction. Context factories receive MCP request metadata; untyped factory failures fail closed as `AUTH_FORBIDDEN`, typed `RuntimeError`s keep their code, and metrics use an `unknown` tenant ID when identity resolution fails. The adapter dispatches on the `ToolRuntime.tenantMode` declaration, snapshots single-tenant tools at server creation, and rejects non-object root schemas. Lifecycle tests cover stdio EOF, application abort, SIGTERM, concurrent close callers, onclose propagation, and connection-failure cleanup. Stdio also closes on SIGINT; remote transport authentication is not implemented.

## Milestone 3 — OpenAPI compiler

- [x] Parse and validate OpenAPI 3.0 and 3.1.
- [x] Map operations, parameters, request bodies, and response schemas.
- [x] Resolve nested and composed `$ref` schemas deterministically.
- [x] Preserve required fields, enums, formats, and numeric and string constraints in generated validators.
- [x] Generate stable tool names and descriptions.
- [x] Detect circular references, invalid schemas, and tool-name collisions; fail with actionable diagnostics.
- [x] Translate supported JSON Schema constructs into validators.
- [x] Map authentication schemes to explicit policies, including alternative (OR) and combined (AND) requirements; never silently drop a requirement.
- [x] Report unsupported constructs and ambiguous mappings.
- [x] Enforce outbound destination policy (allowlist, private-range and metadata blocking, redirect revalidation) in `@chainmcp/executor`; generated-server wiring remains open.
- [x] Bind `context.signal` to upstream calls in `@chainmcp/executor` and release executor resources on timeout or cancellation.
- [x] Emit a deterministic generation manifest with a toolset hash and a regeneration diff.
- [x] Validate compiled output with an MCP client and an Inspector conformance check.
- [x] Document one end-to-end example in `docs/getting-started.md` and `examples/`.
- [x] Add deterministic compiler tests and fixtures.

**Exit criteria:** a representative API contract compiles into validated tools with documented limitations; generated executors bind the cancellation signal and the outbound destination policy to upstream I/O; output is byte-identical for the same contract and compiler version; and a runnable example is documented in `docs/getting-started.md`.

**Status (2026-10-21):** the compiler and the first upstream executor slice are
implemented. The compiler parses one YAML/JSON OpenAPI 3.0 or 3.1 document,
validates document structure, resolves local references, enumerates operations,
builds audited object-root input schemas from path/query/header parameters and
JSON request bodies, translates 3.0 nullability, and emits deterministic
source/contract/toolset hashes plus `diffManifests()`. It records parameter and
request-body bindings, maps declared responses in status-key order with their
description, selected media type, and translated response schema, and expands
security requirements into explicit OR alternatives and AND scheme sets with
copied credential metadata and required scopes. Response schemas are
descriptive metadata, and authentication is not enforced. Object `allOf`
intersections are flattened deterministically for inputs; nested and composed
local references are resolved with cycle/depth limits; the runtime-supported
constraints are preserved and enforced; unsupported input annotations are
rejected in strict mode and reported when droppable in permissive mode; input
`oneOf`/`anyOf`/`not`, conditional/dependent/pattern composition, and remote
references are always rejected. Path-item and operation-level `servers` overrides
and inbound `callbacks` are rejected in strict mode (`UNSUPPORTED_SERVERS`,
`UNSUPPORTED_CALLBACKS`) or warned in permissive mode. Non-default parameter
`style`, `explode`, `allowReserved`, and unknown parameter keys are strictly
validated and rejected in strict mode (`PARAMETER_UNSUPPORTED`, `PARAMETER_INVALID`)
or warned in permissive mode, with warnings preserved in the manifest and tool entries.

`@chainmcp/executor` converts compiled operations into runnable tools. It maps
path, query, header, cookie, and request body inputs (JSON, `application/x-www-form-urlencoded`,
and `multipart/form-data`); enforces an exact host allowlist,
HTTPS by default, fixed protocol/port, and same-host redirects; rejects any DNS
answer in loopback, private, shared, link-local, metadata, multicast,
documentation, or reserved ranges; pins the resolved address and verifies the
peer; rejects compressed and oversized responses; and binds `context.signal`
plus a total timeout to upstream I/O. Form-urlencoded requests support `explode: true/false`,
multipart requests support file and binary base64 decoding with per-part caps (`maxMultipartPartBytes`),
and cookie parameters are validated and formatted into `Cookie` headers without overriding
upstream credentials.

The `examples/petstore` project compiles a contract, binds the executor,
registers the tools in the shared runtime, and serves them over stdio. The MCP
Inspector CLI lists and calls those tools; `pnpm conformance:inspector` asserts
both operations and runs in CI.

Input union composition remains open. Response validation is implemented in
`@chainmcp/executor` (`validateResponses`, default `warn`, optional `enforce`)
rather than in the compiler, and compilation is wired into the CLI `build` and
`export` flow. Compiled authentication policies are mapped by the compiler but
enforced at runtime, not by the compiler. Remaining gaps are recorded in
`docs/limitations.md` rather than left implicit here.

## Milestone 4 — Smart caching and token accounting

- [x] Add bounded in-memory cache for development (LRU, bounded retained bytes/entries, per-entry cap, TTL cap, and JSON value depth/node limits).
- [x] Add optional Redis adapter (`@chainmcp/cache-redis`, with bounded commands, validated keys/values, TTLs, and an injectable client).
- [x] Implement safe, versioned, hashed cache key construction and tenant/principal/authorization-context partitioning.
- [x] Cache eligible read operations only by default (opt-in `ToolDefinition.cache`; authorization, validation, and rate limiting still run on hits; key/partition/store failures bypass instead of failing the call).
- [x] Add TTL, invalidation, and field projection (TTL and exact-match invalidation are implemented; `createFieldProjector()` provides bounded declarative include/exclude paths).
- [x] Enforce output-level policy and a token-budgeted projection on tool results (per-tool opt-in `ResultProjector` or built-in `createFieldProjector()`, mandatory JSON output, and `output.maxTokens` enforced before caching and measurement).
- [x] Integrate tokenizer adapters (optional synchronous `Tokenizer` with id, exact/estimate declaration, and count).
- [x] Distinguish exact counts from estimates (recorded as `tokenUsage.measurement`; estimates are never relabeled).
- [x] Record cache hit ratio and token metrics (per-invocation hit/miss/bypass and `tokenUsage`; aggregated ratios are computed by exporters).

**Exit criteria:** tests demonstrate cache isolation and accurate labeling of token measurements.

**Status (2026-10-21):** all Milestone 4 items are implemented and covered by
tests. Remaining distributed concerns (bulk invalidation, request coalescing) are
tracked outside M4; declarative field projection is in core and the optional
Redis adapter is published as `@chainmcp/cache-redis`.

## Milestone 5 — Authentication and rate limiting

- [x] Separate inbound MCP authorization from upstream credentials.
- [x] Add pluggable upstream credential providers.
- [x] Add encrypted secret storage abstraction.
- [x] Support required OAuth flows.
- [x] Handle refresh, expiry, rotation, and revocation.
- [x] Implement tenant, principal, and tool quotas.
- [x] Implement concurrency limits and retry-after behavior.

**Exit criteria:** unauthorized requests fail closed, secrets remain protected, and quota enforcement works across processes when using a distributed adapter.

**Status (2026-10-22):** all Milestone 5 items are implemented and covered by
tests. Inbound identity and authorization (`ToolContext.principal`, `OperationScopeAuthorizer`)
remain separated from upstream credentials; caller arguments cannot inject or override
authorization headers. Upstream credentials (`apiKey`, `http` basic/bearer, `oauth2`) are
resolved per scheme and tenant by pluggable `UpstreamCredentialProvider` adapters
(`StaticCredentialProvider`, `EnvCredentialProvider`, `SecretStoreCredentialProvider`,
`CompositeCredentialProvider`, and `OAuthClientCredentialsProvider`); provider output is
validated against the credential shapes and invalid material fails closed. Secrets at rest are
protected by `EncryptedSecretStore` using authenticated AES-256-GCM encryption, 96-bit random
IVs, 128-bit authentication tags, key-name AAD binding, and key rotation support.

Scope of the OAuth item: only the RFC 6749 client credentials grant is implemented, which is
the only grant current contracts require. That grant issues no refresh token, so expiry means
re-acquiring the token; there is no refresh-token rotation. Token invalidation clears the
entries an instance knows about and deletes their persistent copies, while cross-process
revocation of entries another process wrote is out of scope because `SecretStore` has no scan
operation (delete the derived `buildOAuthTokenStoreKey(...)` entry or rely on token expiry).
Token acquisition is an outbound call: inside the executor it runs through the same exact host
allowlist, address classification, DNS pinning, peer verification, redirect refusal, and
response cap as API requests, and store keys are derived with a segment-encoding helper so
tenant, principal, scheme, and scope values cannot break the key grammar. Secret rotation
applies to `EncryptedSecretStore` key rotation, not to OAuth refresh tokens.

The `@chainmcp/rate-limit` package provides `InMemoryRateLimiter` and `DistributedRateLimiter`
(backed by Redis with atomic Lua scripts for rolling-window quota checks and concurrency permit
management), enforcing quotas and concurrency limits partitioned by tenant, principal, tool,
or globally. All matching scopes are evaluated per call: a denial rolls back quota recorded
earlier in the same check, so a rejected call never consumes another scope's budget. Local
window memory is bounded by least-recently-used eviction (`maxTrackedWindows`, default
10,000). `retryAfterSeconds` is the exact time until the oldest request leaves the window for
quota denials, and a conservative one-second lower bound for concurrency denials. Exit-criteria
evidence combines unit tests, executor credential and egress tests, and an opt-in integration
suite that runs the Lua scripts against a real Redis (CI job `redis-integration`); the default
`pnpm check` path stays hermetic.

`@chainmcp/config` wires `security.allowedUpstreamHosts` directly into executor options with strict hostname syntax validation (no schemes, ports, or wildcards), and wires `rateLimit` and `auth` (inbound authorizers and upstream providers) into runtime and executor options via factory helpers (`buildExecutorOptions`, `buildRuntimeOptions`, `createRateLimiterFromConfig`, and `createUpstreamCredentialProviderFromConfig`). `createRateLimiterFromConfig` auto-constructs zero-dependency Redis clients from `rateLimit.redis.url` or `CHAINMCP_REDIS_URL`, shares client instances with `@chainmcp/cache-redis`, logs startup reachability and quota health without secrets, and enforces an explicit outage failure policy (`fail-closed` default, `fail-open` configurable) (RM-15). `@chainmcp/cache-redis` hardens the zero-dependency client with TLS (`rediss://`), ACL authentication, connection pooling (lazy connect, checkout PING health check, graceful drain), exponential reconnect backoff with jitter, and automatic credential redaction, with optional `redis.tls` configuration wired through `@chainmcp/config` (RM-16).

## Milestone 6 — JSON navigation, logging, and analytics

- [x] Add bounded JSON path selection.
- [x] Add filtering, pagination, and shape inspection.
- [x] Enforce depth, size, and execution limits.
- [x] Define an injectable logger interface with levels and structured records.
- [x] Add validated logging configuration, including level validation and environment-variable mapping.
- [x] Enforce secret and sensitive-field redaction at the logger boundary; exclude request and response bodies by default.
- [x] Correlate log records with request, tool call, and contract revision identifiers.
- [x] Define output sinks, retention, and separation between diagnostic and audit logs.
- [x] Test level filtering, redaction, correlation fields, and logger-failure isolation.
- [x] Emit structured usage and performance events.
- [x] Integrate OpenTelemetry.
- [x] Define retention and redaction defaults.

**Exit criteria:** large and adversarial JSON documents remain bounded; analytics and logs exclude secrets and response bodies by default; and logs honor the configured level, emit structured and correlated records, and cannot change tool results when delivery fails.

**Status (2026-10-26):** all Milestone 6 items are implemented and covered by
tests. `@chainmcp/json-navigation` provides bounded path selection (`selectPath`),
shape inspection (`inspectShape`), pagination (`paginate`), and declarative
filtering (`filterData`) with strict enforcement of depth (default 16, max 64),
node counts (default 50,000), array items (default 1,000), result byte limits
(default 50,000 bytes), and execution time (default 5,000ms), and exports runnable
MCP tool definitions (`json_inspect_shape`, `json_select_path`, `json_paginate`,
`json_filter`). Circular references throw and prototype pollution keys
(`__proto__`, `prototype`, `constructor`) are strictly rejected. Navigation
operates strictly on authorized and projected data.
`@chainmcp/core` defines portable `Logger`, `LogLevel`, `LogRecord`, and
`LogCorrelationContext` interfaces, and `InMemoryToolRuntime` logs correlated
invocation lifecycle records while completely isolating logger failures.
`@chainmcp/analytics` implements `createLogger` with log-level filtering,
case-insensitive secret scrubbing, token pattern redaction, and default body
exclusion. It routes diagnostic logs and security audit logs to separate sinks
(`ConsoleSink`, `MemorySink`, `MultiSink`), implements
`OpenTelemetryMetricsSink` and `ToolTracer` over `@opentelemetry/api`, and
provides `RollingAnalyticsAggregator` for sliding-window performance and cache
hit-ratio accounting.
`@chainmcp/config` adds validated `logging`, `jsonNavigation`, and `analytics`
schemas, maps `CHAINMCP_LOG_LEVEL`, and wires loggers, metrics, and OpenTelemetry
tracers (`ToolTracer`) into runtime options via `buildRuntimeOptions`.
`ToolTracer` instruments tool invocations (`tool.<name>`) and child spans
(`cache.read`, `upstream.call`, `projection`, `cache.write`) with OpenTelemetry
context propagation, configurable sampling ratio, cancellation handling, and strict
redaction of secrets without payload body or argument leakage (RM-14).

## Milestone 7 — Generated servers

- [x] Implement `init`, `validate`, `build`, `serve`, and `export`.
- [x] Generate a portable project with a pinned contract revision.
- [x] Share runtime and policy implementations.
- [x] Add generation manifests and reproducibility checks.
- [x] Add Docker templates and deployment documentation.
- [x] Test generated projects from clean installations.

**Exit criteria:** an exported server builds and runs independently.

**Status (2026-10-26):** all Milestone 7 items are implemented and covered by
tests. `@chainmcp/cli` implements the developer CLI with `init`, `validate`,
`build`, `serve`, and `export` commands via Node.js native `util.parseArgs` with
strict asynchronous I/O (`chainmcp/no-blocking-io`). `chainmcp export` generates
portable standalone projects containing pinned contract snapshots in
`spec/openapi.yaml`, configuration in `chainmcp.config.yaml`, TypeScript configs,
multi-stage `Dockerfile` templates, `.dockerignore`, `.gitignore`, `README.md`,
and an immutable generation manifest (`chainmcp.manifest.json`) recording
`manifestVersion`, `generatorVersion`, `compilerVersion`, `contractRevision`,
`sourceHash`, `toolsetHash`, and individual tool hashes.
Generated servers share the `@chainmcp/*` runtime, executor, server, auth,
analytics, and JSON navigation implementations without duplicating policy logic
(preserving ADR 0002). Reproducibility checks (`verifyProjectManifest`,
`--check` on `build` and `export`) assert exact byte-for-byte and hash identity.
Deployment documentation is established in `docs/deployment.md`.
Upstream base URL scheme, port, and path prefix are preserved end-to-end
through `chainmcp init`, configuration `contract.baseUrl`, `security.allowInsecureHttp`,
and generated server templates without arbitrary host synthesis.
`chainmcp diff` implements schema-level comparison via `diffContracts` with the
RM-12 breaking-change taxonomy (breaking, potentially-breaking, non-breaking),
`--fail-on <level>`, `--fail-on-breaking`, and machine-readable `--json` output (`schemaVersion: 1`).
End-to-end integration tests (`end-to-end.test.ts`) demonstrate that an exported
server compiles with `tsc` and runs independently, discovering and executing both
OpenAPI-compiled tools and JSON navigation tools over the official MCP SDK
client.

## Milestone 8 — Tool sources and code-first authoring

OpenAPI compilation is the default tool source, not the only one. This
milestone makes a blank, code-first project a supported deployment without
forking the runtime or bypassing policy.

- [x] Define a `ToolSource` boundary that produces `ToolDefinition`s, with OpenAPI compilation as one implementation.
- [x] Add a manual tool source whose tools pass through the same validation, authorization, caching, rate-limit, cancellation, and output-policy pipeline as compiled tools.
- [x] Add an authoring facade (working name `defineTool()`) that accepts a supported `JsonSchema` and an optional Zod adapter, lowering to the audited schema subset and rejecting unsupported schemas at definition time.
- [x] Add `chainmcp init --blank` (or equivalent) that scaffolds a project with one hand-written example tool and no contract.
- [x] Add `chainmcp dev` for a local authoring loop, using stdio first and HTTP once the transport lands.
- [x] Document the code-first path in `docs/getting-started.md`, `API_REFERENCE.md`, and `CONFIGURATION.md`, and add a runnable example.
- [x] Test policy parity between manual and compiled tools, including error mapping, cancellation, and response caps.

**Exit criteria:** a developer can scaffold a project without an OpenAPI document, define a tool in code, and call it from an MCP client with the same authorization, validation, and output guarantees as a compiled tool. Tool handlers are trusted application code shipped by the deploying developer; the server never evaluates user-supplied source.

**Status (2026-10-26):** all Milestone 8 items are implemented and covered by
tests. `@chainmcp/core` defines the portable `ToolSource` boundary and
implements `registerSource(source: ToolSource): Promise<void>` on `InMemoryToolRuntime`.
`@chainmcp/executor` implements `OpenApiToolSource` wrapping compiled OpenAPI
operations and `UpstreamExecutor`.
`@chainmcp/authoring` provides the `defineTool()` authoring facade, `zodToJsonSchema()`
lowering, and `ManualToolSource`. Zod and raw JSON Schemas are lowered and audited at
definition time via `auditInputSchema`, rejecting unsupported constructs (unions of
complex types, recursive `$ref`, functions) before server startup.
Policy parity tests (`parity.test.ts`) demonstrate 100% equivalence between manual and
compiled tools across input validation, authorization scopes, rate limiting,
cooperative cancellation/timeouts, output projection, cache partitioning/hits,
and safe error concealing without leaking internal messages or credentials.
`@chainmcp/cli` implements `chainmcp init --blank` for contract-free scaffolding
and supports code-first projects across `validate`, `serve`, `build`, `export`, and `dev`
over both stdio and Streamable HTTP transports with reproducible manifests.
A runnable code-first example is provided in `examples/code-first` with automated
integration tests over the official MCP SDK client.
Documentation is updated in `docs/getting-started.md`, `API_REFERENCE.md`,
`CONFIGURATION.md`, and `ARCHITECTURE.md`, ADR 0019 is accepted, and ADR 0025 is recorded.

**Non-goals:** a visual tool editor, arbitrary code upload, and a hosted control plane. The declarative builder is tracked post-1.0.

## Milestone 9 — Dynamic gateway

- [x] Add versioned contract registry.
- [x] Bind each contract revision to tenant policy.
- [x] Load and reload revisions atomically.
- [x] Enforce per-contract authentication and network policies.
- [x] Support rollback and revision disabling.
- [x] Test tenant isolation and concurrent reloads.

**Exit criteria:** multiple contracts can be served safely without cross-tenant access.

**Status (2026-10-26):** all Milestone 9 items are implemented and covered by
tests. `@chainmcp/gateway` implements `ContractRegistry` and `DynamicGateway`
with versioned immutable contract revisions (`revisionId`, `sourceHash`,
`tools`, `destinationPolicy`, `authConfig`, and `limits`).
Candidate revisions are compiled and validated in isolation with
`@chainmcp/compiler` and `@chainmcp/executor`, auditing all input schemas and
destination allowlists before activation. Tool name collisions within a revision
and across active contracts for the same tenant are rejected at candidate
validation and activation; distinct tenants may safely publish identical tool
names without collision or cross-talk.
Atomic state swap (`this.activeRuntime = nextRuntime`) serialized by an
asynchronous mutex ensures in-flight requests complete cleanly while new
requests immediately observe updated revisions.
Rollback reactivates prior revisions atomically and disabling removes tools
from discovery and execution, emitting structured, redacted audit events
(`contract_published`, `contract_activated`, `contract_disabled`,
`contract_rolled_back`).
Per-contract network destination policies and upstream credentials are strictly
isolated per contract revision.
Multi-tenant isolation tests demonstrate that callers without context fail with
`AUTH_REQUIRED`, callers missing tenant context in multi-tenant mode fail closed
with `TENANT_REQUIRED` (with `tenant_resolution_failed` audit emission and no
implicit `'default'` fallback), and cross-tenant requests fail closed as `TOOL_NOT_FOUND`
without leaking other tenants' inventory.
ADR 0008 is accepted, and ADR 0026 is recorded.

## Milestone 10 — Stable release

- [x] Complete public API review.
- [x] Publish supported-version matrix.
- [x] Complete security and dependency review.
- [x] Add load, resilience, and fault-injection tests.
- [x] Document migration and rollback procedures.
- [x] Configure signed releases and software bill of materials.
- [ ] Meet all 1.0 release gates in `RELEASES.md` (tooling and evidence are in place; the release itself is withheld).

Public APIs across all 15 workspace packages are reviewed and stabilized with
strict TypeScript definitions and ESM entrypoints.
The supported-version matrix and lifecycle policy are published in...
`docs/supported-versions.md`, documenting Node.js (>=20.11, 20 and 22 LTS),
operating systems, OpenAPI (3.0.x and 3.1.x), Model Context Protocol TypeScript
SDK (v2), Redis (7+), and configuration (`version: 1`). CI workflow tests all
packages and inspector conformance across Node 20.x and 22.x LTS.
Security and dependency audit (`pnpm audit --audit-level=high`) verified zero
high or critical vulnerabilities; `docs/risk-register.md` is updated to reflect
all Phase 1–3 security and reliability risks as done.
Comprehensive load, resilience, and fault-injection test suites in
`@chainmcp/core` and `@chainmcp/executor` verify 1,000 concurrent requests across
50 tenants without cross-talk or corruption, 500 mixed chaos requests under
intermittent network drops, socket aborts, and 503 errors, safe fail-open
cache degradation under load, rate limiter backpressure and semaphore release,
and cooperative cancellation (`AbortSignal`).
Migration and rollback procedures for standalone generated servers and the
dynamic gateway are documented in `docs/migration-and-rollback.md` and
troubleshooting guides in `docs/troubleshooting.md`.
Software Bill of Materials (SBOM) generator script (`scripts/generate-sbom.mjs`)
produces CycloneDX 1.5 JSON metadata (`dist/sbom.cdx.json`) capturing all 15
workspace packages and 315 transitive dependency components from `pnpm-lock.yaml`.
Automated release workflow (`.github/workflows/release.yml`) configures signed
releases with npm provenance (`--provenance`) and Changesets publishing.
All 1.0 tooling and release evidence described above is in place, and
ADR 0027 is recorded.

**Status (2026-11-03):** the 1.0 release is intentionally deferred. The
workspace stays pre-1.0 on one unified version, and the open gate is evidence
from a real production deployment plus expanded test coverage, not missing
implementation. `RELEASES.md` records the unchecked checklist items and
`docs/limitations.md` records the capability boundaries operators should
expect.

## Post-1.0 — Declarative tool builder and admin UI

Not part of the 1.0 critical path. A visual builder is a separate product
surface that requires persistence, an admin identity model, and a dynamic
registry. It must reopen the persistence and control-plane decisions recorded
as ENT-04/ENT-05 in `docs/risk-register.md`, and it requires an ADR before
implementation.

- [x] Define a versioned declarative tool descriptor (name, schema, method, URL, auth reference, policy) executed by the bounded HTTP executor.
- [x] Add a self-hosted admin API and local UI for creating, validating, previewing, and publishing descriptors.
- [x] Persist descriptors with tenant ownership, revision history, and rollback.
- [ ] Route descriptor-backed tools through the same policy, SSRF, redaction, and audit paths as compiled tools.
- [ ] Exclude arbitrary code upload, hosted SaaS control plane, and unaudited execution.

**Status (2026-11-02):** the descriptor, self-hosted admin, persistence, and
rollback slices are implemented and covered by tests; the shared-policy audit
and scope exclusions remain open.
`@chainmcp/declarative` defines a closed `descriptorVersion: 1` JSON document
containing the tool name and description, an audited object-root input schema
with `additionalProperties: false`, a fixed HTTP method, a relative path
template with path/query/header/cookie parameter bindings, an optional JSON
body, auth references (OR alternatives of AND scheme names, with OAuth scopes),
and a policy (runtime scopes, read-only cache TTL, output field selection and
token budget, timeout). Parsing rejects absolute URLs, transport-owned headers,
unbound or non-primitive input properties, unsupported schema constructs,
unbalanced or unmatched path placeholders, unknown auth schemes, scopes on
non-OAuth schemes, and cache on non-read methods, with stable
diagnostic codes and issue paths. Credential shape is supplied by the
deployment (`DeclarativeAuthSchemeMap`); secrets remain in the executor's
`UpstreamCredentialProvider` and are never accepted from descriptor input.

`DeclarativeToolSource` lowers each descriptor to a `CompiledOperation` and
binds it through the deployment's `UpstreamExecutor`, so descriptor-backed
tools inherit the exact host allowlist, HTTPS default, DNS pinning and peer
verification, same-host redirect revalidation, timeout, response cap, and
response JSON checks of the executor, plus the shared runtime's validation,
authorization, rate-limit, cache, and output stages. Each tool carries a
deterministic `sha256` descriptor revision as its `contractRevision`.
Descriptor version 1 supports JSON request bodies and JSON responses only.
ADR 0028 records the decision; `docs/declarative-tools.md` documents usage
and limitations.

`@chainmcp/admin` adds the self-hosted operator surface for that descriptor
format. It authenticates deployment-issued bearer tokens (constant-time
comparison, minimum length, explicit tenant scope) and exposes
`/api/v1/tenants/{tenant}/contracts/{contract}/` routes for validation,
static preview, publication, active-tool listing, and revision history, plus a
dependency-free console at `/` with a strict CSP. Tenant scope is enforced
before contract binding lookup, so a scoped token cannot enumerate other
tenants. Validation and preview re-use the deployment's `DeclarativeAuthSchemeMap`
and never contact the upstream API. Publication lowers a fresh
`UpstreamExecutor` and `DeclarativeToolSource`, then calls
`DynamicGateway.publishContract({ tools })`, inheriting tenant ownership,
revision ids, activation, collision checks, runtime rebuild, and audit; the
descriptor set and per-tool revisions are stored in revision metadata. The
Node transport binds loopback by default, refuses non-loopback binds without
`allowRemote`, and validates `Host`, `Origin`, and `Sec-Fetch-Site` before the
handler runs. Admin audit events record token id, tenant, contract, revision,
tool count, and reason codes without tokens, arguments, or credentials.
Descriptor documents and revisions are persisted through a
`DescriptorRevisionStore`. The default is in-memory;
`FileDescriptorRevisionStore` writes a versioned JSON snapshot with `0600`
permissions, fsync, and atomic rename, caps the file at 10 MiB and history at
100 revisions per contract, and is single-writer. Publication records a
`candidate`, publishes to the gateway, then marks it `active` and the previous
record `superseded`; a gateway rejection marks the candidate `failed`, and a
store rejection prevents publication. Admin revision ids (`dset_…`) are
distinct from gateway revision ids (`rev_…`), and both are recorded. Rollback
(`POST .../rollback` with a stored revision id) revalidates the stored
descriptors, republishes them as a new gateway and admin revision with
`rollbackOf` set, and therefore survives a restart while keeping history
append-only. `DeclarativeAdmin.restore()` republishes each bound contract's
active stored revision at startup, since the gateway registry is in memory; it
reports restored, skipped (`already_active`, `descriptors_invalid`), and
failure entries instead of throwing. Store records contain no credentials and
are revalidated on restore and rollback, so a tampered file fails closed.
There is still no database adapter, cross-process writer lock, retention
pruning, or CLI entry point.
ADR 0029 and ADR 0030 record the decisions; `docs/declarative-admin.md`
documents routes, persistence, recovery, and security posture.

**Exit criteria:** a self-hosted operator can publish a declarative HTTP tool through an admin surface without editing code, and the tool is indistinguishable from a compiled tool at invocation time.

## Platform Evolution: v0.3.1 to v1.0.0 (Execution, Observability & Studio)

Following the stabilization of the core compiler, policy shield, and dynamic gateway in `v0.3.1`, this track matures ChainMcp into an end-to-end execution, observability, and visual curation platform.

### Milestone 11: `v0.4.0` — `@chainmcp/storage` (Unified Persistence & Payload Store)

Introduce a dedicated `@chainmcp/storage` workspace package graduating ChainMcp from ephemeral in-memory state and single-writer flat JSON snapshots to durable local and cloud persistence without compromising the zero-dependency developer experience.

- [x] Define portable `StorageDriver`, `KeyValueStore`, `BlobPayloadStore`, and `TelemetryRingBuffer` interfaces.
- [x] Implement `MemoryStorageDriver` for ephemeral testing, CI runs, and stateless CLI validation.
- [x] Implement `SqliteStorageDriver` using Node 22 built-in `node:sqlite` in WAL (`PRAGMA journal_mode = WAL;`) mode at `~/.chainmcp/studio.db` to allow concurrent readers and single-writer safety across stdio servers and studio UIs.
- [x] Implement `PostgresStorageDriver` interface for multi-replica cloud gateway deployments (ADR 0034, `0.8.0`).
- [x] Persist versioned control-plane contracts, revisions, and encrypted credentials (`chainmcp_contracts`, `chainmcp_revisions`, `chainmcp_credentials`).
- [x] Back server-side JSON payload handles (`json_create_handle`) with storage TTL expiration and byte caps (`chainmcp_json_handles`).
- [x] Implement non-blocking, batched telemetry event persistence with automatic row-cap or TTL pruning (`chainmcp_telemetry_events`).

**Exit criteria:** `@chainmcp/storage` supports memory and zero-native-addon SQLite WAL drivers, persists and verifies result handles across process restarts, and passes all unit and tenant-isolation tests. Verified in `0.4.0`.

### Milestone 12: `v0.6.0` — Universal MCP Telemetry & Active Proxy Engine

Expand `@chainmcp/analytics` and `@chainmcp/gateway` to capture comprehensive telemetry and enforce governance across native ChainMcp servers and external third-party MCP servers (e.g. Python FastMCP, Go).

- [x] Implement a lightweight OTLP/HTTP ingestion sink (`/v1/traces`, `/v1/metrics`) with GenAI/MCP span-to-metric derivation.
- [x] Implement Active MCP-to-MCP Proxy Mode in `@chainmcp/gateway` wrapping external `stdio` and Streamable HTTP MCP servers with ChainMcp's cache, rate limiters, and token budgets.
- [x] Maintain sub-5ms synchronous in-memory policy enforcement while offloading telemetry writes asynchronously to `@chainmcp/storage`.
- [x] Inject W3C `traceparent` context into `params._meta` on proxy requests to stitch outer gateway metrics and inner tool execution into unified traces.

**Exit criteria:** an external FastMCP or stdio server can be proxied through ChainMcp with automated token budgeting, cache hit/miss accounting, rate limiting, and correlated OTLP traces.

### Milestone 13: `v0.7.0` — ChainMcp Web Studio (`chainmcp studio`)

Deliver a visual local-first web studio built atop `@chainmcp/admin` and `@chainmcp/storage` for tool curation, payload optimization, and observability.

- [x] Visual tool curation: browse discovered endpoints from OpenAPI specs or proxied servers, handpick active tools, and prune unused endpoints to prevent LLM context bloat.
- [x] Interactive Projection Playground: test-fire tools against upstream APIs, inspect raw vs projected payloads side by side, and configure `createFieldProjector()` include/exclude paths with live token-saving diffs.
- [x] Unified Live Shield & OTel Observability Dashboard reading from shared SQLite WAL or memory telemetry storage.
- [x] Git-backed bidirectional config synchronization: persist all Studio UI changes directly back to `chainmcp.config.yaml` and descriptor files.
- [x] One-click client export snippets for Claude Desktop, Cursor, and Claude Code with secret redaction (`config explain`).

**Exit criteria:** `chainmcp studio` launches a local zero-dependency UI displaying live invocation metrics from SQLite WAL, allowing interactive field projection testing with token savings visualization. Verified in `0.7.0`.

### Milestone 14: `v0.8.0` — Hybrid Lifecycle, Marketplace Meta-MCP & Agent Self-Improvement

Unify dynamic gateway iteration with standalone server exports while enabling agent-assisted tool optimization with human-in-the-loop review.

- [x] "Stage in Gateway, Eject to Standalone" workflow: hot-load and test contracts dynamically in `@chainmcp/gateway`, then export to standalone Docker/Node projects with `chainmcp export`.
- [x] Agent-callable Meta-MCP server: expose compiler, declarative, and admin lifecycle actions as tools for coding agents (Claude, Gemini, Cursor).
- [x] Telemetry-driven diagnostics: provide diagnostic tools allowing agents to analyze latency, timeouts, and oversized responses.
- [x] Human-in-the-Loop (HITL) approval gates: agents propose field projections or description refinements; modifications require explicit operator approval before atomic revision activation.

A follow-up documentation pass closed the remaining Milestone 14 surface gap:
`chainmcp agent-server`, `chainmcp diagnostics`, and `chainmcp proposals`
shipped in `0.8.0` without appearing in `docs/`, so `docs/meta-mcp.md` now
documents the Meta-MCP server, its 14 tools, the approval gate, the
diagnostics hint families and storage requirements, and the
list/diff/approve/reject proposal workflow. Three registry entries
(`meta-mcp-agent-server`, `telemetry-diagnostics`, `hitl-proposal-approval`)
tie the page to the M14 command tests, raising `pnpm docs:check` to 18
capabilities. Documentation-only; no behavior changed.

The last unindexed surfaces are now covered too: `chainmcp doctor` has a
configuration-triage section in `docs/troubleshooting.md` and finally appears
in `--help` (it shipped undocumented there), and `chainmcp eject` has
`docs/eject.md` covering revision resolution, curation, destination-policy
validation, output layout, and limits, plus a row in the generated-server
command matrix. Registry entries `cli-doctor` and `gateway-eject-standalone`
bring `pnpm docs:check` to 20 capabilities.

**Exit criteria:** an external agent can analyze tool telemetry, propose a response projection, and have the operator approve the change as a reversible gateway revision. Verified in `0.8.0`.

### Milestone 15: `v1.0.0` — Enterprise Release Gates & Production Hardening

- [x] High-availability cloud validation: load-test multi-replica `@chainmcp/gateway` backed by PostgreSQL (`@chainmcp/storage`) and Redis under sustained traffic.
- [x] Soak testing: verify bounded retention of result-handle payloads (`@chainmcp/storage` memory and SQLite drivers) under high-volume `json_create_handle` writes, bounded handle caches when warming from persistent storage, and clean drain-then-cancel shutdown with concurrent in-flight sessions.
- [x] Documentation and verification parity: 100% link-to-test coverage via `pnpm check` and `pnpm docs:check`.

**Status (2026-12-02):** soak coverage is in
`packages/storage/tests/soak.test.ts`,
`packages/json-navigation/tests/soak.test.ts`, and the burst-drain case in
`packages/server/tests/http.test.ts`. They assert that 4,000 memory-driver
handle payloads and 2,400 SQLite payloads stay TTL-bounded without a background
job, that 1,000 handle writes stay within the LRU count/byte caps with backing
rows correspondingly deleted, that cache warming from persistent storage
respects the caps, and that 25 concurrent sessions complete their in-flight
tool calls before shutdown. The soak work fixed three retention defects:
expired blob rows and entries are now pruned on write (amortized every 64
writes), evicted or expired handles delete their persisted payload, and handle
entries warmed from storage count against the same caps as fresh ones. It also
fixed a concurrency defect: `serveHttp` gave the SDK handler a single shared
`McpServer` instance, so a second concurrent session failed with HTTP 500; the
factory now builds one instance per session. Retention soak coverage remains
SQLite- and memory-only; the PostgreSQL driver landed later (ADR 0034) and its
multi-replica growth is still unverified (see `docs/limitations.md`).

**Status (2026-12-03):** every entry in `docs/capability-evidence.json` now
cites an executable test. The `token-accounting` entry points at
`packages/core/tests/token-accounting.test.ts` and `cors-default-disabled` at
the default-CORS case in `packages/server/tests/http.test.ts`; previously both
cited markdown. The only remaining documentation citation is the `docOnly`
`sql-not-implemented` entry, which asserts a negative claim that no test can
exercise. `scripts/check-doc-capabilities.mjs` now rejects markdown evidence for
code capabilities and non-test-looking paths, and it exits non-zero when drift
is printed (it previously printed the drift list but left the exit code at 0,
so the `pnpm check` gate could pass with broken evidence). Regression coverage
for both rules and the exit code is in
`scripts/check-doc-capabilities.test.mjs`.

The same pass audited `docs/limitations.md` against the tree and corrected four
statements that had gone stale as later milestones landed: the opt-in
`createResilientUpstreamTransport` (bounded retries for idempotent methods and a
per-host circuit breaker) was documented as absent, HITL approval was described
as fully deferred although it guards agent/admin proposals, the SQLite-backed
`StorageDescriptorRevisionStore` was missing from the descriptor-revision
boundary, and `chainmcp admin` / `chainmcp studio` were described as having no
CLI entry point. The matching "no retries" sentence in
`packages/executor/API.md` was corrected too. Documentation-only; no behavior
changed.

A follow-up documentation pass closed the remaining Milestone 13 surface gap:
`chainmcp studio` shipped in `0.7.0` with no page in `docs/`, so `docs/studio.md`
now documents the command, options, config discovery and storage, the seven
console panels, the Studio-specific API routes, its security posture, and its
limits. Two registry entries (`web-studio`, `studio-loopback-guard`) tie the
page to `packages/cli/tests/studio.test.ts`, raising `pnpm docs:check` to 15
capabilities, and the stale "No CLI command or configuration schema yet"
limitation in `docs/declarative-admin.md` was corrected.

**Status (2026-12-05):** `PostgresStorageDriver` now exists in
`@chainmcp/storage` per ADR 0034, so the storage half of the HA validation is
available. It mirrors the SQLite schema (`chainmcp_kv`, `chainmcp_blobs`,
`chainmcp_telemetry`), stores epoch milliseconds as `bigint` and payloads as
`text`, enforces tenant predicates in every statement, and imports the optional
`pg` peer dependency lazily (`POSTGRES_DRIVER_MISSING` when absent).
`@chainmcp/config` gained `storage.driver: postgres` with `url` as a designated
secret field, `maxPoolSize`, and `ssl`; `chainmcp serve`, `studio`, and `eject`
now share the same pooling driver through `createStorageDriverFromConfig`.
Functional integration tests (`packages/storage/tests/postgres.integration.test.ts`)
run in CI against a real Postgres service and cover isolation, TTL, retention,
telemetry pruning, and close/reopen persistence. The HA item stays open: the
sustained multi-replica gateway load test against Postgres and Redis has not
been run, and there is no migration runner, pool tuning guidance, or failover
validation yet.

**Status (2026-12-07):** the multi-replica HA load test is implemented in
`packages/gateway/tests/ha.integration.test.ts` and runs in CI as the
`ha-integration` job. It starts three independent gateway replicas, each with
its own PostgreSQL pool and Redis client, serves MCP over Streamable HTTP, and
drives 1,200 calls (400 per replica, 25-way concurrency) through every replica.
It verifies globally shared tenant quotas through Redis, Redis-backed caching
within a replica, cross-replica PostgreSQL key-value and result-handle
persistence, shared telemetry aggregation, and continued service plus payload
readability after one replica is closed. Local validation on 2026-12-07
measured p50 27.8–28.9 ms and p95 49.2–52.6 ms across two runs. `docs/high-availability.md` documents the
topology, sizing, probes, outage behavior, rolling deploys, and remaining gaps.

The validation also surfaced a control-plane gap: revision IDs are generated
per process, and cache keys include the revision ID, so replicas that
independently publish the same contract do not reuse each other's Redis cache
entries. A shared revision registry or stable cross-replica revision identity is
not implemented; rate limits, key-value data, result handles, and telemetry are
shared. Automatic failover, session migration, and a migration runner also
remain open; they are recorded in `docs/limitations.md` rather than implied by
this checkbox.

**Status (2026-12-07, PostgreSQL retention soak):** the PostgreSQL driver now
has its own soak coverage in
`packages/storage/tests/postgres.integration.test.ts`, run by the
`postgres-integration` CI job against a real Postgres service. It drives 1,600
short-TTL result-handle payload writes (eight batches aged past their TTL) and
3,000 telemetry events through the ring buffer, and asserts that the live blob
rows and retained bytes stay bounded relative to the written volume, that the
amortized write-time sweep and `pruneExpired()` leave no expired rows, and that
the telemetry table holds exactly its configured capacity rather than the full
push volume. Both cases passed on 2026-12-07 against `postgres:16-alpine` across
repeated runs. This is a seconds-long retention soak, not a multi-hour
production soak; PostgreSQL physical space remains subject to autovacuum.

**Status (2026-12-08, shared revision identity):** the control-plane gap is
closed for cache reuse. `ContractRegistry` and `DynamicGateway` accept
`revisionIds: "process" | "content"` (ADR 0035). With `"content"`, the revision
ID is a digest of the tenant, contract, source hash, sorted tool names,
normalized destination policy, required scopes, and limits, so independently
bootstrapped replicas that publish identical content derive the same ID.
Because cache keys include `contractRevision`, those replicas now reuse each
other's Redis entries. Republishing unchanged content is idempotent: it returns
the existing revision (original `createdAt`/metadata, one history entry).
`gateway.config.yaml` exposes the same switch as top-level `revisionIds`, wired
through `chainmcp gateway serve`. The HA integration suite now boots every
replica with `revisionIds: "content"` and asserts that a second replica serves
the first replica's cached value with a `hit` and without executing the tool;
two local runs passed on 2026-12-08 against `postgres:16-alpine` and
`redis:7-alpine`. The registry itself remains process-local: revisions are not
replicated, and a persisted registry, automatic failover, and session migration
are still open in `docs/limitations.md`.

**Status (2026-12-08, versioned PostgreSQL migrations):** the schema gap is
closed for PostgreSQL. `PostgresStorageDriver.init()` now runs an append-only
migration ledger (`chainmcp_schema_migrations`) instead of unversioned DDL
(ADR 0036). A database-wide advisory lock with a bounded 30-second wait
serializes replicas that start together, each migration commits atomically with
its ledger row, and SHA-256 checksums turn edited migrations, unknown versions,
and ledger gaps into stable startup errors. Migration 1 is the previous
idempotent baseline, so existing databases adopt the ledger in place. The
runner is forward-only (no down migrations) and exported as
`runPostgresMigrations(pool)` for release jobs; SQLite remains unversioned.
Integration coverage in `packages/storage/tests/postgres.integration.test.ts`
applies the baseline to a fresh schema, proves repeat and concurrent runs apply
once, and asserts the three drift refusals. `docs/high-availability.md` now
documents the migration runbook.

**Status (2026-12-08, persisted revision registry):** the control-plane
records are now shareable. With `revisionRegistry.enabled`, `DynamicGateway`
writes serializable revision records and an active pointer per contract through
a `RevisionStore` backed by the configured storage driver (ADR 0037).
`syncRevisions()` (or the `syncIntervalMs` poll) applies another replica's
activation, rollback, or disable to the local registry and emits the normal
audit events; `KeyValueRevisionStore` uses the existing tenant-partitioned
key-value store. Records never contain handlers, upstream credentials, tool
arguments, or results, so a replica that never compiled the shared revision
reports it as `missing` and keeps its own content. The store requires
`revisionIds: "content"` and `storage.enabled: true`; boot publication remains
explicit desired state, so a replacement replica re-activates the content it was
configured with. The HA integration suite now asserts a rollback and a disable
propagating across three replicas, in addition to shared cache identity.
Automatic failover and cross-replica session migration remain open in
`docs/limitations.md`.

**Exit criteria:** all release gates in `RELEASES.md` are verified under sustained load testing and documented with production runbooks.

## Deferred and out of scope

The following are recorded in `docs/risk-register.md` with status and
re-evaluation triggers. They are deliberately not milestones:

- OAuth authorization-code and refresh-token flows, token introspection, OIDC
  discovery, and cross-process token revocation. The Milestone 5 client
  credentials grant needs none of them; revisit with a real contract, and keep
  placeholders out per `AGENTS.md`.
- Retries, backoff, circuit breakers, and health checks beyond explicit retries
  for idempotent operations.
- Orphaned process and container cleanup, and multi-OS CI matrices (release
  hardening).
- Pluggable persistence, configuration rollback, audit dashboards, usage
  metering, and any hosted control plane.
- Approval gates beyond client-side confirmation and destructive-tool design.

Deferred does not mean unimportant. It means no failing test and no place on
the current vertical slice.

## Definition of done

Every feature must include:

1. Implementation and input validation.
2. Unit and integration tests.
3. Public API and configuration documentation.
4. Error and failure behavior.
5. Security and tenant-isolation review.
6. Observability and redaction behavior.
7. Compatibility and migration assessment.
8. An updated roadmap entry.

Do not skip milestones merely to make the roadmap appear complete.
