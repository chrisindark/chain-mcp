---
"@chainmcp/gateway": minor
"@chainmcp/config": minor
"@chainmcp/cli": patch
---

Add an opt-in persisted contract revision registry (ADR 0037). `DynamicGateway` accepts a `RevisionStore` and `revisionSyncIntervalMs`, and `KeyValueRevisionStore` stores revision records and active pointers through the existing `@chainmcp/storage` key-value layer. `syncRevisions()` applies another replica's activation, rollback, or disable to the local registry; executable handlers and upstream credentials stay process-local. `gateway.config.yaml` exposes `revisionRegistry.enabled`, `namespace`, and `syncIntervalMs`, requiring `revisionIds: "content"` and `storage.enabled: true`. The default remains a process-local registry.
