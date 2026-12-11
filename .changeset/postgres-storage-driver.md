---
"@chainmcp/storage": minor
"@chainmcp/config": minor
---

Add `PostgresStorageDriver` per ADR 0034: the same key-value, blob payload, and telemetry ring-buffer semantics as SQLite, backed by the optional `pg` peer dependency and created with idempotent DDL. `@chainmcp/config` gains `storage.driver: postgres` with a secret-resolved `storage.url`, `maxPoolSize`, and `ssl`, so `serve`, `studio`, and `eject` share one driver.
