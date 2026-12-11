---
"@chainmcp/gateway": minor
"@chainmcp/config": minor
"@chainmcp/cli": patch
---

Add opt-in content-addressed contract revision IDs (ADR 0035). `revisionIds: "content"` on `DynamicGateway`/`ContractRegistry`, or top-level `revisionIds` in `gateway.config.yaml`, derives the revision ID from contract content and policy, so independently bootstrapped replicas converge on one ID and reuse each other's revision-partitioned cache entries. Republishing unchanged content is idempotent; the default `"process"` strategy is unchanged.
