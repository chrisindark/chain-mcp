# Dynamic Gateway

## Purpose

Serve multiple API contracts through one shared MCP service with strict tenant isolation, immutable versioned revisions, atomic candidate activation, and per-contract authentication and network policies.

The implementation is provided by `@chainmcp/gateway`.

## Registry model

Each `ContractRevision` contains:

- **`revisionId`:** Immutable digest-based identifier (e.g. `rev_<hash>`). Derived per process by default; with `revisionIds: content` it is derived from the revision content and policy, so independent replicas agree on it (ADR 0035).
- **`contractName`:** Contract name (1-64 alphanumeric characters, underscores, or hyphens).
- **`tenantId`:** Tenant that owns and is authorized to access the revision.
- **`sourceHash`:** SHA-256 integrity hash of the raw contract source or tool definitions.
- **`createdAt`:** Creation timestamp.
- **`status`:** `"candidate"` | `"active"` | `"disabled"` | `"superseded"` | `"rolled_back"`.
- **`tools`:** Validated tool definitions stamped with `contractRevision` and `ownerTenantId`.
- **`destinationPolicy`:** Per-contract `baseUrl` and strict `allowedHosts` allowlist.
- **`authConfig`:** Optional contract-level `requiredScopes` and upstream `credentialProvider`.
- **`limits`:** Optional request/response byte caps, redirect limits, and execution timeouts.
- **`metadata`:** Optional arbitrary deployment metadata.

## Publication and reload workflow

1. **Candidate Compilation & Validation:**
   - Supply OpenAPI 3.0/3.1 YAML/JSON text or an array of code tool definitions.
   - OpenAPI specs are compiled in isolation with `@chainmcp/compiler` using strict mode.
   - Outbound tools are constructed via `@chainmcp/executor` bound specifically to the contract's `baseUrl`, `allowedHosts`, and `credentialProvider`.
   - Tool input schemas are audited against `auditInputSchema` to ensure linear-time validation bounds.
   - Tool name collisions are verified: duplicate tool names within the revision or against other active contracts for the same tenant are rejected before activation.
   - A candidate `ContractRevision` is stored in the `ContractRegistry`.
2. **Audit Event Emission:**
   - A redacted `contract_published` audit event is emitted to the configured `GatewayAuditSink`.
3. **Shared Registry Persistence (opt-in):**
   - When a `revisionStore` is configured, the candidate record is written to the shared store before activation. The record contains revision identity, tool summaries, destination policy, required scopes, limits, and metadata — never handlers, upstream credentials, tool arguments, or results.
   - Activation, rollback, and disable update the stored lifecycle status and the active pointer. A store failure fails the operation instead of silently diverging.
4. **Atomic Activation:**
   - When activated (default `autoActivate: true`), the revision status becomes `"active"`.
   - Any prior active revision for that contract becomes `"superseded"`.
   - The gateway constructs a new `InMemoryToolRuntime` snapshot with all currently active tools across all tenants, and atomically updates `this.activeRuntime = nextRuntime`.
   - An asynchronous mutex prevents race conditions during concurrent reloads.
   - In-flight requests on the prior runtime snapshot continue executing undisturbed; new requests immediately see the newly active revision.
   - A `contract_activated` audit event is emitted.

## Disabling and rollback

- **Disabling:** `gateway.disableContract(tenantId, contractName)` marks the active revision `"disabled"`. Its tools immediately become invisible to `listTools` and uncallable (`TOOL_NOT_FOUND`). A `contract_disabled` audit event is emitted.
- **Rollback:** `gateway.rollbackContract(tenantId, contractName, targetRevisionId)` reactivates a prior revision in the contract's history and marks the current active revision as `"rolled_back"`. A `contract_rolled_back` audit event is emitted.

## Tenant and network isolation

1. **Discovery Isolation:** `gateway.listTools(context)` strictly scopes results to `context.tenantId`. Calls without a caller context fail closed with `AUTH_REQUIRED`, and calls with an empty tenant ID in multi-tenant mode fail closed with `TENANT_REQUIRED`.
2. **Invocation Isolation:** `gateway.callTool(name, input, context)` resolves against `context.tenantId`. Attempting to call another tenant's tool fails closed with `TOOL_NOT_FOUND`, making cross-tenant inventory completely indistinguishable from nonexistent tools (ADR 0008). Invocations lacking a tenant ID fail closed with `TENANT_REQUIRED` and emit a `tenant_resolution_failed` audit event.
3. **No Implicit 'default' Fallback:** The dynamic gateway does not guess or fall back to an implicit `"default"` tenant. If no tenant can be resolved for a request requiring tenant context, it fails closed with error code `TENANT_REQUIRED`.
4. **Tenant Resolution Precedence:** When an inbound verifier is configured, the authenticated principal's tenant claim (`authTenant`) takes precedence over any CLI or configuration default: `authTenant ?? explicitTenant`. An explicit `tenant` (or `--tenant`) is also passed to JWT verification as the fallback tenant, so it applies only to tokens that carry no tenant claim.
5. **Explicit JWT Tenant Mapping:** Gateway mode is multi-tenant, so JWT verification requires tenant identity to come from an explicit source: `auth.inbound.jwt.tenantClaim`, programmatic `mapClaims`, or the configured `tenant` fallback. Without one, `chainmcp gateway serve` fails at startup. Implicit `tenantId`/`tid` claims are not consulted in gateway mode, and a token that verifies without a tenant is rejected as `TENANT_REQUIRED`.
6. **Gateway Boot Validation:** Running `chainmcp gateway serve` without an inbound verifier (`auth.inbound`) or an explicit tenant flag/option (`--tenant <id>` / `tenant: string`) refuses to start with an explicit error.
7. **Name Independence:** Two different tenants can safely register tools with identical names (e.g. `listUsers`) without collision or cross-talk.
8. **Network Destination Isolation:** Outbound HTTP tools use an executor bound to the specific contract revision's `allowedHosts`. Requests cannot connect to another tenant's or contract's upstream hosts.
9. **Credential Isolation:** Outbound requests use the revision's configured `credentialProvider`, preventing credential leakage across contracts.
10. **Cache Isolation:** Cache keys incorporate `tenantId` and `contractRevision`, guaranteeing cached results for one tenant or revision cannot be retrieved by another.

## CLI deployment (`chainmcp gateway serve`)

You can run the dynamic gateway directly using the CLI:

```bash
# Serve gateway using gateway.config.yaml over HTTP or stdio
chainmcp gateway serve --config gateway.config.yaml

# Override transport and port from command line
chainmcp gateway serve --config gateway.config.yaml --transport http --port 3333
```

### Operator revision control

When `revisionRegistry.enabled` is true, a shared store is authoritative for
revision history and activation. Operators can inspect and change that state
without an MCP client:

```bash
# List revisions for the tenant (the active one is marked with *)
chainmcp gateway revisions --config gateway.config.yaml --tenant tenant-crm

# Activate a revision that every replica has already published
chainmcp gateway activate --config gateway.config.yaml --tenant tenant-crm \
  --contract customers --revision rev_0123456789abcdef

# Roll back to an earlier revision
chainmcp gateway rollback --config gateway.config.yaml --tenant tenant-crm \
  --contract customers --revision rev_fedcba9876543210

# Disable the active contract and clear the shared active pointer
chainmcp gateway disable --config gateway.config.yaml --tenant tenant-crm \
  --contract customers
```

These commands write the same lifecycle records and active pointer as
`DynamicGateway`; running replicas apply the change on their next
`revisionRegistry.syncIntervalMs` tick. They never persist handlers or
credentials, and they fail closed on an unknown revision, a tool-name
collision with another active contract, a contract with no active revision to
disable, a missing tenant, or a registry that is not enabled. A revision that a replica has not published locally is reported as
`missing` by that replica rather than being served, so roll every replica to
the revision's content before activating it. Add `--json` for machine-readable
output.

### Example `gateway.config.yaml`

```yaml
version: 1
name: enterprise-dynamic-gateway
tenant: tenant-crm # Explicit fallback tenant for callers with no tenant claim
server:
  transport: http
  host: 0.0.0.0
  port: 3333
  path: /mcp
revisionIds: content # Optional: "process" (default) or "content"
storage: # Required when revisionRegistry.enabled is true
  enabled: true
  driver: postgres
  url: ${CHAINMCP_DATABASE_URL}
revisionRegistry: # Optional shared revision records and activation state
  enabled: true
  syncIntervalMs: 5000
contracts:
  - name: customers
    tenantId: tenant-crm
    spec: contracts/customers.yaml
    destination:
      baseUrl: https://api.customers.internal
      allowedHosts:
        - api.customers.internal
    auth:
      requiredScopes:
        - crm:read
```

## Revision identity across replicas

By default (`revisionIds: "process"`) a revision ID combines a timestamp with a
per-registry counter, so every publication is unique to the process that made
it. That is correct for a single instance, but two replicas that publish the
same contract independently get different IDs, and because cache keys include
`contractRevision`, they cannot reuse each other's cached results.

Set `revisionIds: content` (config) or `new DynamicGateway({ revisionIds:
"content" })` (programmatic) on every replica of a multi-replica deployment.
The ID then hashes the tenant, contract, source hash, sorted tool names,
destination policy, required scopes, and limits. Identical content derives the
same ID everywhere, so shared caches line up, and republishing unchanged
content is idempotent: it returns the existing revision, its original
`createdAt` and metadata, and does not append a duplicate history entry.

Cache reuse assumes identical content means identical behavior. Manually
supplied tools with the same name, description, and schema but different
handler code derive the same ID. Content addressing aligns identities; it does
not replicate revisions. See ADR 0035.

## Shared revision registry

To share revision history and activation state across replicas, configure a
`RevisionStore` programmatically or enable `revisionRegistry` in the gateway
configuration (ADR 0037):

```yaml
revisionIds: content
storage:
  enabled: true
  driver: postgres
  url: ${CHAINMCP_DATABASE_URL}
revisionRegistry:
  enabled: true
  namespace: chainmcp_contract_revisions
  syncIntervalMs: 5000
```

```ts
import { DynamicGateway, KeyValueRevisionStore } from "@chainmcp/gateway";

const gateway = new DynamicGateway({
  revisionIds: "content",
  revisionStore: new KeyValueRevisionStore({
    store: storageDriver.getKeyValueStore("chainmcp_contract_revisions"),
  }),
  revisionSyncIntervalMs: 5_000, // 0 disables polling
});

// Manual reconciliation, e.g. from an admin endpoint.
const result = await gateway.syncRevisions();
// { activated, deactivated, missing, errors }
```

Each replica still compiles and registers its own executable tools. The store
holds revision records and one active pointer per contract. `syncRevisions()`
activates a shared revision that is materialized locally, disables a contract
the shared store disabled, and reports revisions this replica never published
under `missing`. Enabling a store without `revisionIds: content` fails fast.

Publication is an explicit desired-state action: a replica that republishes its
configured contracts re-activates that content, even if another replica had
rolled it back. See [`docs/high-availability.md`](./high-availability.md) for
the operational runbook.

## Programmatic usage

```ts
import { DynamicGateway, createGatewayServer } from "@chainmcp/gateway";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

const gateway = new DynamicGateway();

// Publish and activate a contract
await gateway.publishContract({
  tenantId: "tenant-acme",
  contractName: "billing-api",
  source: openApiYamlSource,
  destinationPolicy: {
    baseUrl: "https://api.billing.acme.com",
    allowedHosts: ["api.billing.acme.com"],
  },
  authConfig: {
    requiredScopes: ["billing:read"],
  },
});

// Create MCP server
const server = createGatewayServer(gateway, {
  name: "acme-gateway",
  version: "0.1.0",
  createContext: async (req) => ({
    requestId: String(req.id),
    tenantId: resolveTenantFromAuth(req.authInfo),
    principal: resolvePrincipalFromAuth(req.authInfo),
  }),
});
```

## Active MCP-to-MCP proxy mode

ChainMcp allows external MCP servers—including `stdio` child processes and Streamable HTTP endpoints (such as Python FastMCP, Go, or Node MCP utilities)—to be governed seamlessly through the dynamic gateway:

```ts
// Proxy an external stdio or Streamable HTTP MCP server
await gateway.publishProxyContract({
  tenantId: "tenant-acme",
  contractName: "python-fastmcp-tools",
  proxy: {
    transport: "http",
    url: "https://mcp-internal.acme.corp/sse",
    headers: {
      Authorization: `Bearer ${process.env.INTERNAL_MCP_TOKEN}`,
    },
    toolPrefix: "fastmcp_",
    cacheEligible: ["fastmcp_fetch_customer", "fastmcp_query_inventory"],
  },
  authConfig: {
    requiredScopes: ["tools:execute"],
  },
});
```

### Governance and trace context injection

1. **Automatic Tool Discovery:** On publication, `gateway.publishProxyContract()` connects to the upstream server, queries `tools/list`, and registers strongly-typed tool definitions stamped with the contract revision and owning tenant ID.
2. **Unified Policy Pipeline:** Proxied tool calls pass through all standard ChainMcp governance layers:
   - Inbound scope and role-based authorization (`@chainmcp/auth`).
   - Tenant-level and principal-level token-bucket rate limits (`@chainmcp/rate-limit`).
   - Partitioned hashed caching for `cacheEligible` tools (mutations default to never cached).
   - Context window protection through token budgeting and result projection (`@chainmcp/core`, `@chainmcp/json-navigation`).
3. **W3C `traceparent` Propagation:** When invoking tools on downstream MCP servers, ChainMcp injects a standard W3C `traceparent` (`00-{traceId}-{spanId}-{flags}`) into `params._meta.traceparent`, alongside correlation attributes (`tenant.id`, `principal.id`, `request.id`). If downstream servers export telemetry to ChainMcp's `/v1/traces` OTLP sink (ADR 0032), distributed traces stitch together automatically.
4. **Clean Shutdown:** Calling `await gateway.close()` gracefully disconnects and drains all managed proxy client transports and subprocesses.

## Scope boundary

The dynamic gateway is a deployment mode for the open-source runtime, not a requirement for using generated servers. Both modes share the identical core runtime execution pipeline (ADR 0002).
