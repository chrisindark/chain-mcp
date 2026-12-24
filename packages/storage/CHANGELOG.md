# @chainmcp/storage

## 0.14.0

### Minor Changes

- ab82647: Add bundle/revision telemetry attribution, additive storage migrations and filters, local Studio telemetry capture, bundle metrics/insights/compare APIs, and a Studio Insights panel with evidence-backed next-version suggestions applied through the existing composer/proposal flow.

### Patch Changes

- Updated dependencies [ab82647]
  - @chainmcp/core@0.14.0

## 0.13.0

### Patch Changes

- @chainmcp/core@0.13.0

## 0.12.0

### Patch Changes

- @chainmcp/core@0.12.0

## 0.11.3

### Patch Changes

- Updated dependencies [2375a36]
  - @chainmcp/core@0.11.3

## 0.11.2

### Patch Changes

- Updated dependencies [2599c05]
  - @chainmcp/core@0.11.2

## 0.11.1

### Patch Changes

- Updated dependencies [c134a71]
  - @chainmcp/core@0.11.1

## 0.11.0

### Patch Changes

- @chainmcp/core@0.11.0

## 0.10.0

### Patch Changes

- @chainmcp/core@0.10.0

## 0.9.0

### Minor Changes

- bd79acc: Add a versioned PostgreSQL schema migration runner (ADR 0036). `init()` applies an append-only ledger (`chainmcp_schema_migrations`) under a PostgreSQL advisory lock, records each migration atomically with a SHA-256 checksum, and verifies applied migrations on every start; the original schema is migration 1, so existing databases adopt the ledger in place. `runPostgresMigrations(pool)` is exported for release jobs or init containers. Applied migrations are immutable and there are no down migrations; SQLite remains unversioned.
- f711a16: Add `PostgresStorageDriver` per ADR 0034: the same key-value, blob payload, and telemetry ring-buffer semantics as SQLite, backed by the optional `pg` peer dependency and created with idempotent DDL. `@chainmcp/config` gains `storage.driver: postgres` with a secret-resolved `storage.url`, `maxPoolSize`, and `ssl`, so `serve`, `studio`, and `eject` share one driver.

### Patch Changes

- 5c2a05f: Bound result-handle retention under sustained load: expired blob payloads are pruned on write, evicted or expired handles delete their persisted payload, cache warming from storage respects the handle caps, and `serveHttp` builds one MCP server per session so concurrent sessions no longer fail with HTTP 500.
- @chainmcp/core@0.9.0

## 0.8.0

### Patch Changes

- @chainmcp/core@0.8.0

## 0.7.0

### Minor Changes

- 984d136: Add Live Shield & OTel Observability Dashboard from SQLite WAL storage (M13-4):

  - `@chainmcp/storage`: Extended `TelemetryQueryOptions` and `TelemetryRingBuffer` (`MemoryStorageDriver` and `SqliteStorageDriver`) to support `until`, `isError`, `offset`, and `order: "asc" | "desc"` query filters.
  - `@chainmcp/admin`: Added `GET /api/v1/telemetry/metrics` and `GET /api/v1/tenants/{tenant}/telemetry/metrics` endpoints aggregating total requests, cache hit ratio, error rates, p50/p95/p99 duration percentiles, token usage, per-tool breakdown, and 12-bucket timeSeries.
  - `@chainmcp/admin`: Extended `GET /api/v1/telemetry` with status, time bounds, pagination, W3C trace correlation (`traceId`, `spanId`), and automatic secret redaction using `@chainmcp/analytics`.
  - `@chainmcp/admin`: Added Shield & OTel Observability card in Web Studio UI with live metric badges, auto-refresh polling, filter controls, event table, and detail inspection modal.
  - `@chainmcp/cli`: Added Web Studio observability integration tests.

### Patch Changes

- @chainmcp/core@0.7.0

## 0.6.0

### Patch Changes

- @chainmcp/core@0.6.0

## 0.5.0

### Patch Changes

- @chainmcp/core@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies
  - @chainmcp/core@0.4.1

## 0.4.0

### Minor Changes

- Introduce `@chainmcp/storage` workspace package with `StorageDriver`, `KeyValueStore`, `BlobPayloadStore`, and `TelemetryRingBuffer` interfaces, providing `MemoryStorageDriver` and zero-native-addon `SqliteStorageDriver` (using Node.js 22 built-in `node:sqlite` in WAL mode) per ADR 0031.

### Patch Changes

- @chainmcp/core@0.4.0
