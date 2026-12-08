# ADR 0037 — Persisted shared contract revision registry

- **Status:** accepted
- **Date:** 2026-12-08
- **Supersedes:** the process-local-registry boundary in ADR 0035
- **Related:** ADR 0026 (dynamic gateway), ADR 0031 (storage package), ADR 0034 (PostgreSQL storage driver), ADR 0035 (shared contract revision identity), ADR 0036 (versioned schema migrations), Milestone 15 (high availability)

## Context

ADR 0026 made contract revisions immutable and versioned inside a process.
ADR 0035 added content-addressed revision IDs so replicas that publish identical
contracts derive the same ID and share revision-partitioned Redis cache entries.
The registry itself remained process-local: a revision published, activated,
rolled back, or disabled on one replica was invisible to the others, and a
restart lost the revision history entirely. `docs/high-availability.md` recorded
this as the remaining control-plane gap.

Tool definitions carry an `execute` function, and `authConfig` may carry an
upstream `credentialProvider` with secret material. Neither can be serialized
or replicated safely, and a replica cannot invoke another process's handler
closure. Full replication of executable revisions is therefore impossible
without moving tool execution behind another protocol.

The options considered:

1. **Persist the whole revision including handlers.** Rejected: functions are
   not serializable, and persisting credential providers would put secrets in
   the control-plane database.
2. **Persist sources and recompile on every replica.** Only OpenAPI contracts
   have a portable source; code-first and proxy contracts do not, and upstream
   credentials still remain replica-local. This would also turn the registry
   into a compiler job queue.
3. **Persist revision records and active pointers, and reconcile replicas.**
   Replicas keep compiling and registering their own executable revisions, while
   the shared store becomes the authority for revision history and which
   revision a contract should serve. This is the decision.

## Decision

Add an opt-in shared revision registry to `@chainmcp/gateway`:

- **`RevisionStore`** persists `StoredContractRevision` records and
  `ActiveRevisionPointer` entries. Records contain revision identity, tool
  summaries (name, description, input schema), destination policy, required
  scopes, limits, and metadata. They never contain `execute` functions,
  `credentialProvider` instances, tool arguments, or environment values.
- **`KeyValueRevisionStore`** implements the interface over the structural
  key-value contract already provided by `@chainmcp/storage`. Keys are
  partitioned by tenant through the store's `tenantId` column, so one tenant
  cannot read or overwrite another's records. This keeps `@chainmcp/storage` an
  optional integration rather than a new hard dependency of the gateway.
- **`DynamicGateway`** accepts `revisionStore` and `revisionSyncIntervalMs`.
  When a store is configured, publication writes the revision record, and every
  activation, rollback, or disable writes the revision's lifecycle status and
  the active pointer (or clears it). A store failure fails the operation instead
  of silently diverging.
- **`syncRevisions()`** reconciles the local registry with the shared active
  pointer for every tenant/contract pair the replica knows. It activates a
  shared revision when it is materialized locally, disables a contract whose
  shared pointer and history say it was disabled, and reports revisions the
  replica never published under `missing`. `revisionSyncIntervalMs > 0` runs the
  same reconciliation on a timer; `0` keeps it manual. Sync does not write back.
- **Content IDs are required.** Configuring a store with
  `revisionIds: "process"` fails fast, because process IDs are unique per boot
  and can never be reconciled across replicas.
- **Replica publication remains the desired state.** Every replica still boot
  publishes the contracts in its configuration. Because publication is an
  explicit operator action, it activates its candidate and writes the shared
  pointer. A restart therefore reasserts the configured content even if another
  replica had rolled that contract back; rollback propagation is durable for
  running replicas, not across a republish. Operators that need rollback to
  survive replica replacement must roll the configuration back as well.
- **Status is lifecycle metadata, not identity.** Revision identity (content,
  policy, scopes, limits) is immutable. Timestamps, lifecycle status, and
  metadata are local to the writing replica; the first record wins and lifecycle
  updates change only the stored status. The active pointer, not the stored
  status, is authoritative for what a contract serves.
- **Disabled is the absence of a pointer.** Sync only treats a missing pointer
  as a disable instruction when the store already has revision history for that
  contract; an empty namespace means "not recorded yet", not "disabled".

Configuration is opt-in and additive:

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

`revisionRegistry.enabled` requires `storage.enabled: true` and
`revisionIds: content`; the config schema rejects other combinations. The CLI
constructs a dedicated storage driver, passes its key-value store to
`KeyValueRevisionStore`, and `gateway.close()` closes it. Programmatic callers
can pass any `RevisionStore` implementation, including one over a store they
already own.

## Alternatives considered

- **Redis for the registry** was rejected as the primary backend: revision
  history and activation are durable control-plane records, and Redis is
  already the ephemeral quota/cache layer. A `RevisionStore` can be implemented
  over Redis by a deployment that accepts that durability trade-off.
- **Cross-replica revision fetch-on-demand and remote execution** was rejected:
  it requires a new execution RPC surface, introduces a second failure domain
  inside a tool call, and breaks the single-hop executor policy.
- **A distributed lock around activation** was not added. The shared pointer is
  last-writer-wins, matching the existing "publish is desired state" model; a
  lock would serialize explicit operator actions without making a mixed-content
  fleet correct.

## Consequences

- A multi-replica deployment with the registry enabled gets shared revision
  history and converged activation, rollback, and disable for contracts that
  every replica publishes. The HA integration suite asserts this against three
  replicas and PostgreSQL.
- A replica that has not materialized the shared active revision reports it as
  `missing` and keeps serving its own content. It cannot execute another
  process's handlers, and serving nothing automatically would be a larger
  availability regression than reporting the gap.
- Content-addressed identity remains a behavioral assumption: identical
  content must mean identical behavior, including handler code (ADR 0035).
- Publication writes to the store on the control path. A store outage fails
  publication and lifecycle changes; reads, tool discovery, and tool invocation
  continue with the last reconciled local registry. The default remains
  process-local, so single-replica deployments see no new I/O.
- Boot publication overwrites a shared rollback, as described above. This is
  documented in the HA runbook rather than hidden behind timestamp comparison,
  because guessing whether a boot is a rollout or a restart is unsafe.
- Automatic leader election, cross-replica session migration, and remote tool
  execution remain out of scope.

## Security implications

- Only discovery metadata and policy are persisted. Upstream credentials,
  credential-provider functions, handler closures, tool arguments, and results
  never enter the store. `requiredScopes` are authorization metadata, not
  secrets.
- Records are tenant-partitioned, and the store's own access control is the
  boundary. Grant the gateway database user only the tables/namespace it needs;
  the registry is control-plane data and must not be exposed to tenants.
- Stored records are validated on read. Malformed or mismatched records fail
  with `REVISION_STORE_INVALID` rather than being served.
- Tenant identity in a record must match its key; a corrupt row cannot be used
  to cross tenants.
- SSRF, cache-write, and Principal/upstream-credential separation invariants are
  unchanged: the registry stores policy, it does not execute anything.

## Follow-up actions

- Consider a first-class `chainmcp gateway rollback`/activation command so an
  operator action can be distinguished from boot publication.
- Consider persisting contract sources for OpenAPI-only deployments if
  cold-start replication without local config becomes a requirement.
- Revisit optimistic concurrency (a store-level epoch) if two operators
  routinely publish to different replicas at the same time.
