# ADR 0035 — Shared contract revision identity

- **Status:** accepted
- **Date:** 2026-12-08
- **Supersedes:** none
- **Related:** ADR 0026 (dynamic gateway), ADR 0034 (PostgreSQL storage driver), Milestone 15 (high availability)

## Context

ADR 0026 gave the dynamic gateway versioned, immutable contract revisions. Each
revision carries a `revisionId` that is stamped onto every tool in the revision.
The runtime uses `contractRevision` in cache keys, so two calls are only served
from the same cache entry when their revision IDs match.

Revision IDs are currently derived from the tenant, contract name, source hash,
timestamp, and a per-registry counter. That makes each publication unique to the
process that performed it. In a multi-replica deployment every replica boots and
publishes the same contracts independently, so two replicas publish identical
content under different revision IDs and never reuse each other's Redis cache
entries. `docs/high-availability.md` records this as the main control-plane gap
that remains after the Milestone 15 data-plane validation.

The options considered:

1. **Persist a shared revision registry** (PostgreSQL/SQLite) so replicas read
   revisions created by one another. This is the largest change: it needs a
   schema, a migration story, cross-process activation/rollback locking, and a
   lifecycle for revisions whose content is not in that replica's memory.
2. **Keep revisions process-local but make their identity content-addressed.**
   Every replica still compiles and registers its own revision objects, but
   identical content derives an identical ID, so revision-partitioned caches
   line up. No shared state, no locks, no schema change.
3. **Do nothing.** Replicas keep isolated caches; operators can only share
   entries when a single replica serves all traffic.

## Decision

Add an opt-in revision ID strategy, `revisionIds: "process" | "content"`, on
`ContractRegistry` and `DynamicGateway`, wired from gateway configuration as
`revisionIds` (default `"process"`, preserving existing behavior).

With `"content"`:

- The revision ID is `rev_` plus 16 hex characters of a SHA-256 digest over a
  domain tag, the tenant, contract name, source hash, sorted tool names, the
  normalized destination policy (`baseUrl`, sorted `allowedHosts`,
  `allowInsecureHttp`), required authorization scopes, and request/response
  limits. Tool definitions themselves are covered by the source hash: for
  compiled contracts it hashes the OpenAPI source; for tools supplied directly
  the gateway hashes name, description, and input schema.
- Republishing unchanged content returns the existing revision instead of
  recording a new one. Its `createdAt`, metadata, tool objects, and single
  history entry come from the first publication. Publishing changed content
  still creates a new revision, and activation/rollback semantics are
  unchanged.
- The strategy is per registry, so a single-replica deployment keeps `"process"`
  and sees no behavior change.

The shared state remains Redis and PostgreSQL; the contract registry itself is
still process-local. Content addressing aligns IDs, it does not replicate
revisions.

Security invariants are preserved: the digest contains no credentials, no
environment values, and no tool arguments, and it is computed after the
destination policy, tool ownership, and schema audits have passed. Revision IDs
are not secrets, and the authorization partition is still a separate cache key
component.

> **Update (2026-12-08):** Cross-replica revision propagation, left out of scope
> below, is implemented separately as an opt-in persisted registry in
> [ADR 0037](0037-shared-contract-revision-registry.md). Content addressing
> remains the required identity strategy when that store is enabled.

## Consequences

- A multi-replica deployment that sets `revisionIds: "content"` gets
  cross-replica Redis cache reuse for identical contract content, which the HA
  integration suite now asserts.
- Cache reuse is only sound when identical content means identical behavior.
  Two deployments that publish manually supplied tools with the same name,
  description, and schema but different `execute` implementations will derive
  the same revision ID and may serve each other's cached results. This is the
  same class of assumption as publishing the same contract everywhere; it is
  documented rather than validated, because handler code is not hashable.
- Republishing unchanged content is idempotent, so a per-boot bootstrap does not
  grow revision history. Metadata changes alone do not create a new revision;
  operators that need distinct metadata must change content or use
  `"process"`.
- A rollout that switches strategies changes every revision ID once, which
  invalidates existing cache entries by construction (TTL-bounded) and emits
  `tools/list_changed` per replica. This is recorded in the runbook.
- Cross-replica revision propagation, automatic failover, and session migration
  remain out of scope and stay listed as known gaps. A schema migration runner
  was out of scope for this change and is implemented separately in ADR 0036.
