# Architecture

## 1. Overview

The architecture consists of tool sources, a shared runtime, MCP adapters, infrastructure adapters, and two delivery modes. The workspace contains 15 fully implemented packages: `@chainmcp/core`, `@chainmcp/config`, `@chainmcp/auth`, `@chainmcp/cache-redis`, `@chainmcp/compiler`, `@chainmcp/executor`, `@chainmcp/rate-limit`, `@chainmcp/server`, `@chainmcp/analytics`, `@chainmcp/json-navigation`, `@chainmcp/cli`, `@chainmcp/authoring`, `@chainmcp/declarative`, `@chainmcp/admin`, and `@chainmcp/gateway`. OpenAPI compilation is one tool source; tools may also be registered from application code through the authoring facade or from versioned declarative descriptors.

```mermaid
flowchart TD
    subgraph Sources["Tool Sources"]
        Contract["OpenAPI 3.0 / 3.1 Contract"] --> Compiler["@chainmcp/compiler"]
        Code["Code-Defined Tools"] --> Authoring["@chainmcp/authoring"]
        Descriptor["Declarative Descriptors"] --> Declarative["@chainmcp/declarative"]
    end

    Compiler --> Tools["Audited Tool Definitions"]
    Authoring --> Tools
    Declarative --> Executor
    Declarative --> Tools

    subgraph Modes["Deployment Modes"]
        Tools --> Srv["Generated Server (@chainmcp/cli)"]
        Tools --> GW["Dynamic Gateway (@chainmcp/gateway)"]
    end

    Srv --> Runtime["Shared Core Runtime (@chainmcp/core)"]
    GW --> Runtime

    subgraph Subsystems["Execution & Policy Subsystems"]
        Runtime --> Auth["Inbound Auth & Scope Verifier (@chainmcp/auth)"]
        Runtime --> Rate["Rate & Concurrency Limiting (@chainmcp/rate-limit)"]
        Runtime --> Cache["Hashed Partitioned Cache (@chainmcp/cache-redis)"]
        Runtime --> Analytics["Redacted Logs & OTel Metrics (@chainmcp/analytics)"]
        Runtime --> JSONNav["JSON Navigation & Slicing (@chainmcp/json-navigation)"]
        Runtime --> Executor["SSRF-Guarded HTTP Egress (@chainmcp/executor)"]
    end

    Executor --> Upstream["Upstream Protected APIs"]
```

## 2. Design goals

- Keep policy logic independent of transport.
- Use one runtime for generated and dynamic execution.
- Make infrastructure dependencies optional and replaceable.
- Ensure contract compilation is deterministic.
- Isolate tenants, principals, credentials, and cached data.
- Make failures observable without exposing sensitive information.

## 3. Monorepo package boundaries

Currently implemented workspace packages are `@chainmcp/core`, `@chainmcp/config`, `@chainmcp/auth`, `@chainmcp/cache-redis`, `@chainmcp/compiler`, `@chainmcp/executor`, `@chainmcp/rate-limit`, `@chainmcp/server`, `@chainmcp/analytics`, `@chainmcp/json-navigation`, `@chainmcp/cli`, `@chainmcp/authoring`, `@chainmcp/declarative`, `@chainmcp/admin`, and `@chainmcp/gateway`. Remaining rows describe planned boundaries; no empty packages are created for them.

| Package                     | Responsibility                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `@chainmcp/core`            | Runtime interfaces, registry, execution pipeline, errors                                               |
| `@chainmcp/compiler`        | OpenAPI parsing, validation, tool generation                                                           |
| `@chainmcp/authoring`       | Code-first tool definitions, schema lowering, and scaffold support                                     |
| `@chainmcp/declarative`     | Versioned declarative HTTP descriptors, validation, and executor lowering                              |
| `@chainmcp/admin`           | Self-hosted operator API and console for validating and publishing descriptors                         |
| `@chainmcp/server`          | Official MCP SDK tool adapter and local stdio transport                                                |
| `@chainmcp/cache-redis`     | Optional shared Redis cache adapter; cache interfaces remain in core                                   |
| `@chainmcp/auth`            | Identity, authorization, and credential abstractions, including the default operation-scope authorizer |
| `@chainmcp/rate-limit`      | Quotas and concurrency limits                                                                          |
| `@chainmcp/analytics`       | Events, metrics, tracing                                                                               |
| `@chainmcp/token-metrics`   | Token measurement and estimates                                                                        |
| `@chainmcp/json-navigation` | Bounded JSON exploration                                                                               |
| `@chainmcp/config`          | Configuration schema and loading                                                                       |
| `@chainmcp/cli`             | Developer commands                                                                                     |
| `@chainmcp/gateway`         | Dynamic multi-contract gateway                                                                         |

Use workspace dependencies. Core packages must not directly depend on concrete Redis, PostgreSQL, or cloud SDKs unless the package specifically implements that adapter.

## 4. Runtime execution sequence

Each tool invocation follows this logical sequence:

1. Resolve the contract revision and tool.
2. Authenticate the inbound MCP caller.
3. Resolve tenant and principal identity.
4. Authorize tool access and required scopes.
5. Validate arguments.
6. Enforce rate and concurrency limits.
7. Compute a safe cache key when caching is permitted.
8. Read from cache if eligible.
9. Execute the upstream operation on a miss.
10. Validate and bound the upstream response.
11. Apply approved response projection.
12. Cache only eligible, correctly partitioned results.
13. Measure token usage or a clearly labeled estimate.
14. Emit redacted metrics and trace events.
15. Return the result through the MCP adapter.

Implementations may optimize this sequence only if security and correctness guarantees remain intact.

The runtime supports two tenancy modes (ADR 0008). **Single-tenant** deployments (generated servers and local stdio) resolve by name exactly as before; a pinned tenant stamps unstamped tools at registration and denies callers carrying a different tenant. **Multi-tenant** deployments (the gateway) require an authorizer at construction, bind every tool to an owner tenant at registration, scope tool resolution and listing to the caller's tenant, and reject cross-tenant tools as unresolvable rather than revealing their existence. Tool listing is identity-scoped and computed per call; there is no pre-filtered static snapshot that could drift from invocation behavior.

Timeout and cancellation are cooperative. The runtime creates a per-call `AbortController`, aborts it when the caller cancels or the timeout elapses, and rejects the caller with `CANCELLED` or `UPSTREAM_TIMEOUT`. This does not forcibly terminate `execute` or release resources it has acquired. Tool and executor implementations must observe `context.signal`, bind it to abortable I/O, and release resources in `finally`. A tool that ignores the signal may continue running after the caller has been rejected.

Argument validation uses the audited JSON Schema subset described in
`API_REFERENCE.md`. It enforces required fields, primitive enums, string
length/pattern/format constraints, numeric bounds and multiples, array
length/uniqueness, and object property counts. Patterns use the linear-time
`re2js` engine so a contract pattern cannot cause catastrophic backtracking;
unsupported patterns and malformed constraint values fail registration.
Structural `uniqueItems` comparison has a bounded depth/node budget and fails
closed when exceeded. Unsupported composition is rejected rather than ignored.

## 4.1 Tool sources and code-first authoring

`ToolDefinition` is the runtime boundary; tool sources produce `ToolDefinition`s
via the `ToolSource` interface (`getTools()`), which `InMemoryToolRuntime.registerSource()`
registers into the shared runtime pipeline:

- **OpenAPI source (`OpenApiToolSource`).** Provided by `@chainmcp/executor`.
  Wraps compiled operations and turns them into tools with deterministic manifests
  and a pinned contract revision.
- **Manual source (`ManualToolSource`).** Provided by `@chainmcp/authoring`.
  Application code defines tools through the `defineTool()` authoring facade
  using Zod schemas or raw JSON Schema. Input schemas are lowered and audited at
  definition time, and every invocation passes through the exact same authorization,
  validation, cache, rate-limit, timeout, cancellation, and output-policy pipeline
  as compiled tools.
- **Declarative source (`@chainmcp/declarative`, post-1.0 slice).** A versioned
  JSON descriptor (name, audited schema, method, relative path, auth
  references, policy) is validated at load time and lowered into a
  `CompiledOperation` for the same bounded executor. No user-supplied code is
  evaluated. The self-hosted admin surface publishes descriptor sets through
  the dynamic gateway, so tenant ownership, revision history, activation, and
  audit are shared rather than re-implemented; durable persistence remains
  open (ADR 0028, ADR 0029).

Compiled tools preserve deterministic manifests and contract hashes. Manual
tools are application code owned by the deploying developer and are not covered
by a contract manifest; they remain subject to the same runtime policy. No
source may bypass registration audits, and no source evaluates user-supplied
source code.

## 4.2 Declarative admin plane

`@chainmcp/admin` is an operator-facing HTTP surface, separate from the
caller-facing MCP listener. It authenticates deployment-issued bearer tokens,
scopes them to tenants, validates descriptor sets, and publishes them through
`DynamicGateway.publishContract({ tools })`:

1. Tenant scope is checked before the tenant/contract binding is resolved, so
   a scoped token cannot enumerate other tenants' contracts.
2. The binding supplies the destination policy, credential scheme map,
   credential provider, and limits. Descriptor input cannot widen them.
3. Validation and preview parse every descriptor with
   `@chainmcp/declarative` and reuse the deployment scheme map. Preview is
   static lowering and makes no upstream request.
4. Publish lowers a fresh `UpstreamExecutor` and `DeclarativeToolSource`, then
   hands the tools to the gateway, which owns revision ids, tenant stamps,
   activation, collision checks, runtime rebuild, and audit.
5. Descriptor revisions and the submitted set are recorded by the descriptor
   store and mirrored in revision metadata, so revision listings can show
   descriptor provenance.

Descriptor revisions are stored behind `DescriptorRevisionStore` with
`candidate → active → superseded/failed` transitions, one active record per
tenant/contract, and admin revision ids (`dset_…`) distinct from gateway
revisions (`rev_…`). Publication writes a candidate, publishes to the gateway,
then activates the record; a gateway rejection marks the candidate failed, and
a store rejection prevents publication. Rollback republishes a stored
superseded revision as a new revision, so it survives a restart and keeps
history append-only. `DeclarativeAdmin.restore()` republishes each bound
contract's active record at startup because the gateway registry is in memory.
The default store is in-memory; `FileDescriptorRevisionStore` writes a
versioned JSON snapshot with `0600` permissions, fsync, and atomic rename, and
is single-writer with byte and revision caps.

The Node transport defaults to loopback and adds a `Host` allowlist (DNS
rebinding) plus same-origin `Origin`/`Sec-Fetch-Site` checks before the admin
handler runs. The bundled console is same-origin with a strict CSP, keeps the
presented token in page memory, and never persists it.

## 5. OpenAPI compiler

`@chainmcp/compiler` converts one OpenAPI 3.0 or 3.1 document into deterministic
operation metadata, including parameter bindings, request-body metadata,
declared response schemas, and authentication policies. The compiler is offline
and emits `CompiledOperation` records. `@chainmcp/executor` is the separate
runtime slice that turns them into `ToolDefinition`s with bounded upstream HTTP
I/O. Credentials, response validation, and generated-server wiring remain
future work.

The pipeline is:

1. Parse one YAML 1.2 or JSON document with duplicate-key, alias, node, depth,
   and byte limits.
2. Validate the version, `info`, `paths`, path items, operations, parameters,
   JSON request bodies, response objects, and security structures.
3. Resolve local `#/...` references only, with cycle and depth limits. Remote
   references are rejected and never fetched.
4. Enumerate operations by sorted path and a fixed method order, so names,
   collisions, diagnostics, and hashes do not depend on source key order.
5. Build an object-root input schema from path, query, header, and cookie parameters
   plus a request body mapped to a `body` property. Operation-level parameters
   override path-level parameters by `(name, in)`. Record sorted parameter
   bindings and request-body media metadata (supporting JSON, `application/x-www-form-urlencoded`,
   and `multipart/form-data` with encoding descriptors) for the executor. Flatten an `allOf`
   of object schemas into one object schema only when properties, `required`,
   and `additionalProperties` can be merged without changing the intersection.
6. Translate OpenAPI 3.0 `nullable`, `readOnly`, and boolean exclusive-bound
   semantics, preserve 3.1 null unions and numeric exclusive bounds, preserve
   the supported validation constraints, and audit the result with
   `auditInputSchema`.
7. Map declared responses in status-key order with their selected media type and
   a descriptive response schema. Response schemas resolve local references,
   omit `writeOnly` properties, and preserve composition keywords; they are not
   used to validate upstream payloads yet.
8. Derive an explicit authentication policy: OR alternatives, AND scheme sets,
   copied credential metadata, required scopes, and preserved anonymous
   alternatives. The policy is metadata at compile time; the runtime enforces
   declared scopes through its authorizer, and `@chainmcp/executor` evaluates
   the alternative structure and resolves credentials when a
   `credentialProvider` is configured (ADR 0018, ADR 0021).
9. Emit `sourceHash`, a canonical-document `contractRevision`, per-tool hashes,
   a `toolsetHash`, and `diffManifests()` output.

Strict mode is the default: unsupported input annotations are errors and the
operation is omitted. Permissive mode may drop annotations that cannot weaken
the supported subset, with a warning. Supported constraints are enforced, not
dropped. Input `oneOf`, `anyOf`, `not`,
conditional, dependent, and pattern composition, remote references, unknown
schema keywords, and schema-valued `additionalProperties` are always errors
because dropping them would accept values the contract rejects. `allOf` is
flattened only for object intersections; incompatible members are errors. Name
collisions are errors in strict mode and are renamed deterministically with a
warning in permissive mode.

Compilation performs no filesystem or network I/O and runs on the normal
asynchronous request path without blocking APIs. The `chainmcp/no-blocking-io`
lint rule enforces that invariant for runtime source.

### Upstream executor

`@chainmcp/executor` binds compiled metadata to the runtime. For each
`CompiledOperation` it creates a `ToolDefinition` whose `execute`:

1. Builds a URL from the configured base URL and the compiled path, filling path
   parameters, appending query, header, and cookie inputs, and serializing request
   bodies (JSON, `application/x-www-form-urlencoded`, or `multipart/form-data`)
   according to recorded bindings. Form bodies support `explode: true/false`, and multipart
   bodies support part headers, binary base64 decoding, per-part size caps (`maxMultipartPartBytes`),
   and total body caps (`maxRequestBytes`). Cookie parameters are strictly validated and
   cannot override credential session cookies. Inputs that cannot be serialized deterministically
   or contain CRLF/injection material are rejected fail-closed.
2. Applies an exact destination allowlist, fixed protocol/port, and URL and
   header size limits.
3. Resolves every hostname, rejects the resolution if any IPv4/IPv6 answer is
   non-public, pins one address in the HTTP lookup, and verifies the connected
   peer.
4. Sends a bounded request with no inbound credentials and no compression
   request.
5. Follows only same-host, same-protocol, same-port redirects, revalidating and
   re-resolving every hop.
6. Caps response headers and body bytes while streaming, requires UTF-8 JSON on
   2xx, and maps failures to safe runtime errors.
7. Binds `context.signal` and a total time budget to DNS waiting and HTTP I/O,
   releasing listeners and timers in `finally`.

The executor resolves upstream credentials via a configured `credentialProvider`,
injecting API keys, Basic/Bearer auth, or OAuth 2.0 tokens into outgoing requests.
Provider output is validated against the declared credential shapes, and invalid
material counts as unresolved so the call fails closed. OAuth token acquisition
is itself an outbound call: the executor hands the provider a token fetcher built
from its own resolver and transport, so the token request inherits the host
allowlist, public-address classification, DNS pinning, peer verification,
redirect refusal, and response cap rather than using the platform fetch.
The executor validates upstream JSON responses against compiled OpenAPI response schemas
according to the configured `validateResponses` mode (`off`, `warn`, `enforce`),
redacting response bodies from logs and error diagnostics to prevent payload leakage.
The executor does not retry requests or honor proxy environment variables. A custom
transport is trusted adapter code; the default Node transport is the component that pins
DNS and verifies the peer.

### End-to-end example

`examples/petstore` wires the compiler, executor, runtime, and stdio MCP adapter
into one runnable project. It compiles a small OpenAPI contract, binds the
operations with an exact allowlist and pinned resolver, and uses an in-process
`UpstreamTransport` fixture so no network or credentials are required. The
example is deliberately not a loopback HTTP server: the destination policy
rejects loopback and private addresses even when allowlisted. `docs/getting-started.md`
documents the Inspector CLI commands, and `pnpm conformance:inspector` asserts
`tools/list` and `tools/call` against the built example.

## 6. Generated server mode

The developer CLI (`@chainmcp/cli`) produces a standalone, portable project via `chainmcp export` containing:

- A pinned contract snapshot in `spec/openapi.yaml` with an integrity hash (`sourceHash`).
- Generated tool definitions and server entry point (`src/server.ts`).
- Project configuration (`chainmcp.config.yaml`) with explicit upstream host allowlists.
- Dependencies pinned through `package.json` referencing published shared packages.
- A generation manifest (`chainmcp.manifest.json`) containing generator, compiler, and contract revisions, source hashes, and a toolset hash.
- Multi-stage `Dockerfile` and ignore files for containerization.
- No embedded production credentials.

Generated servers use the shared runtime package (`@chainmcp/core`), outbound executor (`@chainmcp/executor`), and server adapter (`@chainmcp/server`). Generated source and manifests are deterministic and byte-identical for the same contract and compiler/generator versions. Reproducibility checks (`verifyProjectManifest` and `chainmcp build --check` / `chainmcp export --check`) assert contract and toolset integrity.

## 7. Dynamic gateway mode

The gateway (`@chainmcp/gateway`) serves multiple registered API contracts through a shared process with strict tenant isolation, immutable versioned revisions, atomic candidate activation, and per-contract authentication and network policies.

Each contract revision (`ContractRevision`) contains:

- An immutable digest-based revision identifier (`revisionId`).
- An owner tenant (`tenantId`) and contract name (`contractName`).
- A validated tool registry (`tools`) stamped with the revision and tenant ID.
- An upstream destination policy (`baseUrl`, `allowedHosts`, `allowInsecureHttp`).
- An authorization and credential policy (`authConfig` with `requiredScopes` and `credentialProvider`).
- Resource limits (`limits` with timeouts and byte caps).

New revisions compile and validate in an isolated candidate state (`ContractRegistry.createRevision`), rejecting schema violations, unsupported schemas, invalid destinations, and intra-tenant tool name collisions before activation.

Atomic activation swaps the shared runtime instance (`this.activeRuntime = nextRuntime`), ensuring in-flight requests on previous revisions complete cleanly while new calls immediately observe the updated toolset. Rollback restores a prior revision and disabling removes a contract's tools from discovery and execution, emitting structured, redacted audit events (`contract_published`, `contract_activated`, `contract_disabled`, `contract_rolled_back`). Discovery (`listTools`) and invocation (`callTool`) are strictly scoped to the caller's tenant context: missing context fails closed with `AUTH_REQUIRED`, and cross-tenant requests fail closed with `TOOL_NOT_FOUND` (ADR 0008, ADR 0026).

Replicas can opt into a shared revision registry (ADR 0037). Revision records and per-contract active pointers are written through a `RevisionStore` over the configured storage driver, and `syncRevisions()` applies another replica's activation, rollback, or disable to the local registry. Handlers and upstream credentials remain process-local: the store carries discovery metadata and policy only, and a replica that has not compiled the shared revision reports it as `missing` rather than serving it.

## 8. Core interfaces

```ts
export interface ToolContext {
  requestId: string;
  tenantId: string;
  principal: Principal;
  signal?: AbortSignal;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  operation: OperationPolicy;
  ownerTenantId?: string;
  execute(input: TInput, context: ToolContext): Promise<TOutput>;
}

export interface CacheStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface RuntimeCacheOptions {
  store: CacheStore;
  authorizationPartition(
    context: ToolContext,
    tool: ToolDefinition,
  ): string | undefined;
}

export interface Authorizer {
  authorize(tool: ToolDefinition, context: ToolContext): void | Promise<void>;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export interface RateLimiter {
  check(
    context: ToolContext,
    toolName: string,
  ): RateLimitDecision | Promise<RateLimitDecision>;
  release?(context: ToolContext, toolName: string): void | Promise<void>;
}

export interface MetricsSink {
  record(event: RuntimeEvent): void | Promise<void>;
}
```

The final public interfaces are governed by `API_REFERENCE.md`.

The M2 server adapter snapshots the runtime's tool definitions when
`createMcpServer` is called for single-tenant runtimes and does not observe
tools registered afterward. Multi-tenant runtimes are adapted through
low-level per-request `tools/list` and `tools/call` handlers instead: each
listing establishes the caller identity and enumerates only that caller's
tenant's tools against the shared tenant-scoped registry (ADR 0008), so
discovery and invocation resolve through one code path and a listing whose
identity cannot be established fails closed. The adapter selects this behavior
from the runtime's declared `tenantMode`, not from its concrete class. The
adapter runs trusted context construction inside the runtime invocation
boundary, so untyped failures fail closed as `AUTH_FORBIDDEN`, typed
`RuntimeError`s keep their code, and both are recorded in
metrics. Metrics use the tenant ID `unknown` when context construction fails
before tenant resolution. The context factory receives the MCP request ID,
cancellation signal, and optional HTTP auth info. Stdio closes on EOF,
application abort, SIGINT, or SIGTERM. A `closed` promise and `onclose`
callback expose transport lifecycle; repeated close calls await the same
shutdown. Remote serving and inbound authentication are not implemented.

## 9. Caching invariants

A cache key must incorporate:

- Contract revision.
- Tool identity.
- Canonicalized arguments.
- Tenant identity.
- Principal identity.
- A stable, non-secret authorization partition representing relevant grants or policy state.
- Relevant scopes and response-varying inputs.
- A key-format version.

The store key must be an opaque, fixed-length digest of the canonical key material. Do not place raw tenant, principal, tool, revision, or argument text in store keys. Bound the canonical input size before hashing. Increment the key-format version whenever canonicalization or hashed fields change so old entries become misses instead of colliding with entries written under different semantics.

Never use raw bearer tokens as keys. `createCacheKey` requires a non-empty
authorization partition, and callers must bypass shared caching if they cannot
compute one safely. `ToolDefinition.contractRevision` binds each cacheable tool
to the revision it was compiled from. The runtime invokes a deployment-supplied
`authorizationPartition(context, tool)` callback; returning a blank value,
returning `undefined`, throwing, or producing uncanonicalizable arguments
bypasses caching for that call only. The runtime never derives a partition from
a credential and never falls back to a shared partition.

Caching is opt-in per tool through `ToolDefinition.cache`, and no result is
cached unless the runtime also receives a store. Reads happen after
authorization, validation, and rate limiting, so a hit cannot bypass those
stages. Cache read, write, partition, and key-derivation failures degrade to a
miss or bypass; they never fail the invocation or serve data across partitions.
There is no request coalescing, and cache I/O is not covered by the per-call
execution timeout, so distributed adapters must bound their own latency. The
optional `@chainmcp/cache-redis` adapter bounds each Redis command with
`commandTimeoutMs`, but does not cancel the underlying client command; clients
must configure their own socket timeouts. Writes are not cached by default.
Cache failures must never result in serving data from another tenant or
authorization context.

Output projection and token-budget enforcement happen after execution and
before a cache write. A tool that opts into `output` must be projected; the
runtime rejects an unserializable projection and never falls back to the raw
result. `createFieldProjector()` supplies declarative `include`/`exclude` paths
with bounded depth and traversal; custom `ResultProjector` implementations
remain the extension point for computed policy. The entry written to the cache is the projected value, so a hit cannot
serve unprojected fields and does not re-run projection. Budgets are checked on
the serialized projected value; a count that cannot be verified fails closed.
Because projection policy is not part of the key, changing a projector, budget,
or `output` declaration requires a new cache namespace or contract revision.

Eligible invocations report `cacheOutcome` (`hit`, `miss`, or `bypass`) on the
`tool_invocation` event; the hit ratio is `hit / (hit + miss)` with bypass
reported separately. Invalidation is exact-match only:
`invalidateCachedResult(name, input, context)` recomputes the key from the same
tool, arguments, and caller context and deletes that entry. Hashed keys cannot
be enumerated, so tenant-wide or predicate invalidation requires separate store
namespaces or external metadata (ADR 0005). Invalidation is a trusted operator
surface, not an MCP request, and does not run authorization.

## 10. Token accounting

Token accounting measures the serialized result presented to the model, not merely the raw upstream response.

When a `Tokenizer` adapter is configured, every successful invocation emits
`tokenUsage` on the `tool_invocation` event with the measurement mode (`exact`
or `estimate`), the tokenizer identifier, the count, and the UTF-8 size of the
serialized payload. Cache hits are measured the same way as misses, and the same
event carries `cacheOutcome`, so token and cache metrics can be correlated
without duplicate events. Failed invocations, `undefined` results,
unserializable results, and adapter failures omit `tokenUsage` rather than
guessing.

Adapters declare their own exactness; the runtime never relabels an estimate as
exact. No tokenizer is bundled, because a generic heuristic is not a faithful
count for a specific model. `@chainmcp/config` loads exact adapters from
`tokenMetrics.module` or a factory registered with
`registerTokenizerFactory()`; `exact` without a source fails startup, an
adapter's `id` must match `modelId`, and an adapter declaring `estimate` is
rejected. Deployments that only have an approximation must label it `estimate`
and must not promise savings from it.

A tool that declares `output.maxTokens` gets a hard budget on the serialized
projected result. The runtime applies projection first, then counts, then
rejects over-budget or uncountable results with `OUTPUT_LIMIT_EXCEEDED` or
`OUTPUT_POLICY_VIOLATION` before caching or returning anything. A budget checked
with an `estimate` adapter is only as precise as that estimate; enforcement does
not upgrade the label. The same count is recorded as `tokenUsage`, so the
measured value is the value that passed the budget.

The following remain required before token accounting is complete:

- Per-content-block measurement if multimodal or multi-part results are added.
- Aggregated hit-ratio and token dashboards or exporters.
- A shared serialization path so measurement and the transport do not serialize
  the same result separately.

### Bounded serialization and input size caps

To prevent resource exhaustion from adversarial payloads or unbounded memory allocation:

- **Streaming bounded serialization (`stringifyBounded`):** Output serialization traverses objects and arrays with explicit caps on recursion depth (`maxDepth`), visited nodes (`maxNodes`), and UTF-8 byte length (`maxBytes`, configured via `server.maxResponseBytes`). Traversal aborts immediately upon exceeding limits with `SerializationLimitError` without constructing or buffering the full serialized representation or reading subsequent object properties. Circular references are detected via an identity set.
- **Input size enforcement:** Tool invocation arguments are checked against `server.maxToolInputBytes` (default 1,048,576 bytes) prior to schema validation. Inputs exceeding the threshold are rejected immediately with `INPUT_TOO_LARGE`, ensuring oversized inputs cannot consume resources during schema parsing.

Token counts are metadata; adapters receive the serialized result, so they must
run in-process or in a trusted boundary and must not forward payload text.

## 11. JSON navigation

Navigation tools must operate on bounded JSON data and enforce limits for:

- Input and output bytes.
- Traversal depth.
- Array items.
- Execution time.
- Filter complexity.

Navigation must not bypass upstream authorization or grant access to fields the caller is not allowed to see.

## 12. Error model

Use stable internal error codes, including:

- `CONFIG_INVALID`
- `CONTRACT_INVALID`
- `TOOL_NOT_FOUND`
- `TOOL_ALREADY_REGISTERED`
- `INPUT_INVALID`
- `INPUT_TOO_LARGE`
- `AUTH_REQUIRED`
- `AUTH_FORBIDDEN`
- `TENANT_REQUIRED`
- `RATE_LIMITED`
- `OUTPUT_POLICY_VIOLATION`
- `OUTPUT_LIMIT_EXCEEDED`
- `CANCELLED`
- `UPSTREAM_TIMEOUT`
- `UPSTREAM_FAILURE`

Expose safe messages to clients. Keep stack traces and sensitive diagnostics in protected logs.

The runtime classifies failures by invocation stage. Typed `RuntimeError` values from adapters are preserved. An authorization adapter that throws anything else fails closed as `AUTH_FORBIDDEN` with a safe `Access denied` message, and its cause is retained only for protected diagnostics. Rate limiting is expressed as an explicit `{ allowed: false }` decision; a thrown limiter error is an infrastructure failure and does not produce the `rate_limited` metrics outcome, even if the adapter throws a `RATE_LIMITED` code. See ADR 0006.

## 13. Architecture decision records

Changes to the runtime model, public API, transport strategy, or security boundaries require an ADR under `docs/adr/`.

Each ADR records context, decision, alternatives, consequences, and status.
