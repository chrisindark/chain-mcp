# API Reference: `@chainmcp/storage`

## Factory Functions

- `createMemoryStorageDriver(options?: MemoryStorageDriverOptions): MemoryStorageDriver`
- `createSqliteStorageDriver(options?: SqliteStorageDriverOptions): SqliteStorageDriver`
- `createPostgresStorageDriver(options: PostgresStorageDriverOptions): PostgresStorageDriver`
- `runPostgresMigrations(pool: PostgresMigrationPool): Promise<number[]>`

`PostgresStorageDriverOptions`: `url` (required connection string),
`maxPoolSize` (default `10`), `connectionTimeoutMs` (default `10,000`), and
`ssl` (optional boolean). The constructor throws `StorageError` with
`POSTGRES_URL_REQUIRED` or `POSTGRES_URL_INVALID`; `init()` throws
`POSTGRES_DRIVER_MISSING` when the optional `pg` peer dependency is absent and
`POSTGRES_INIT_FAILED` when the connection or DDL fails. Error messages never
contain the connection string.

## Interfaces

### `StorageDriver`

- `id: string`
- `isConnected: boolean`
- `init(): Promise<void>`
- `close(): Promise<void>`
- `ping(): Promise<boolean>`
- `getKeyValueStore<T>(namespace: string): KeyValueStore<T>`
- `getBlobPayloadStore(namespace?: string): BlobPayloadStore`
- `getTelemetryRingBuffer(options?: TelemetryRingBufferOptions): TelemetryRingBuffer`

### `KeyValueStore<T>`

- `namespace: string`
- `get(key: string, tenantId?: string): Promise<T | null>`
- `set(key: string, value: T, options?: { tenantId?: string; ttlMs?: number }): Promise<void>`
- `delete(key: string, tenantId?: string): Promise<boolean>`
- `list(options?: { tenantId?: string; prefix?: string; limit?: number }): Promise<Array<{ key: string; value: T }>>`
- `clear(tenantId?: string): Promise<void>`

### `BlobPayloadStore`

- `namespace: string`
- `put(handle: string, data: string | Uint8Array, options?: BlobStorePutOptions): Promise<BlobPayload>`
- `get(handle: string, options?: { tenantId?: string; principalId?: string }): Promise<BlobPayload | null>`
- `delete(handle: string, options?: { tenantId?: string; principalId?: string }): Promise<boolean>`
- `pruneExpired(): Promise<number>`

Expired payloads are also deleted automatically during `put` (amortized, once every 64 writes per namespace), so the live set stays TTL-bounded without a background job. `pruneExpired()` force-runs the same cleanup and returns the number of rows or entries removed.

### `TelemetryRingBuffer`

- `push(event: TelemetryEvent): Promise<void>`
- `pushBatch(events: TelemetryEvent[]): Promise<void>`
- `query(options?: TelemetryQueryOptions): Promise<TelemetryEvent[]>`
- `clear(tenantId?: string): Promise<void>`

## PostgreSQL schema and migrations

The PostgreSQL driver creates the same tables as SQLite on `init()`:
`chainmcp_kv` (primary key `namespace, tenant_id, key`), `chainmcp_blobs`
(primary key `namespace, tenant_id, handle`), and `chainmcp_telemetry`
(primary key `id`). Timestamps are `bigint` epoch milliseconds and JSON
payloads are `text`, so values round-trip unchanged. Tenant predicates are in
every statement and the indexes are tenant-first (`tenant_id, timestamp DESC`
for telemetry); partial indexes on `expires_at` keep TTL pruning cheap. See
ADR 0034.

The schema is versioned by an append-only migration list applied from `init()`
(ADR 0036). The ledger is `chainmcp_schema_migrations` (`version` primary key,
`name`, SHA-256 `checksum`, `applied_at`). Each pending migration runs in its
own transaction together with its ledger row; a PostgreSQL advisory lock with
a 30-second bounded wait serializes replicas that start together. Applied
migrations are immutable and verified by checksum on every start. Migration 1
is the original `CREATE TABLE IF NOT EXISTS` baseline, so a database created
before the runner existed adopts the ledger in place without losing data.

Migration failures are `StorageError` values that `init()` rethrows unchanged:

- `POSTGRES_MIGRATION_FAILED` — a migration's SQL failed; it rolled back.
- `POSTGRES_MIGRATION_CHECKSUM_MISMATCH` — an applied migration was edited.
- `POSTGRES_MIGRATION_UNKNOWN_VERSION` — the database was migrated by a newer
  release.
- `POSTGRES_MIGRATION_OUT_OF_ORDER` — the ledger is not a contiguous `1..n`
  prefix.
- `POSTGRES_MIGRATION_LOCK_TIMEOUT` — another process held the advisory lock
  for 30 seconds.

`runPostgresMigrations` returns the versions applied by that call (`[]` when
none were pending) and is exported for release jobs or init containers. There
are no down migrations: roll back by restoring a backup or shipping a forward
fix. SQLite remains idempotent and unversioned.
