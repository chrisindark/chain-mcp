# Migration and Rollback Guide

This guide describes upgrade paths, version migrations, and rollback procedures for both standalone generated servers and dynamic gateway instances.

## 1. Upgrading Generated Servers

Standalone servers generated via `chainmcp export` depend on shared `@chainmcp/*` runtime packages and pin their contract in `spec/openapi.yaml` with a cryptographic `chainmcp.manifest.json`.

### Upgrading Shared Packages

To upgrade an exported server's dependencies:

1. Update `@chainmcp/*` package versions in `package.json`:
   ```bash
   pnpm update "@chainmcp/*"
   ```
2. Verify TypeScript build and test suite:
   ```bash
   pnpm build && pnpm test
   ```

### Re-exporting on Contract Updates

When the upstream OpenAPI contract changes:

1. Run `chainmcp export` targeting the new specification:
   ```bash
   chainmcp export --config chainmcp.config.yaml --spec spec/openapi.yaml --output ./dist-server --force
   ```
2. Validate manifest reproducibility:
   ```bash
   chainmcp build --check
   ```
   The build command compares generated tool hashes against `chainmcp.manifest.json` to verify integrity.

---

## 2. Dynamic Gateway Rollback & Disabling

The dynamic gateway (`@chainmcp/gateway`) manages versioned contract revisions atomically in memory without service downtime.

### Disabling a Faulty Revision

If an active contract revision produces unexpected upstream errors or requires immediate revocation:

```ts
// Immediately hides the contract's tools from discovery and execution
const disabled = await gateway.disableContract("tenant-acme", "billing-api");
console.log(`Contract disabled: ${disabled.revisionId}`);
```

- Tools from this contract will immediately return empty in `tools/list` and fail with `TOOL_NOT_FOUND` in `tools/call`.
- A `contract_disabled` audit event is recorded.

### Rolling Back to a Previous Revision

To restore a previously compiled revision:

```ts
// List historical revisions for this contract
const history = gateway
  .getRegistry()
  .listRevisions("tenant-acme", "billing-api");

// Rollback to the desired revision ID
const previousRevId = "rev_9a8b7c6d5e4f3a2b";
const reactivated = await gateway.rollbackContract(
  "tenant-acme",
  "billing-api",
  previousRevId,
);
console.log(`Reactivated revision: ${reactivated.revisionId}`);
```

- The active runtime snapshot is atomically swapped (`this.activeRuntime = nextRuntime`).
- In-flight requests currently executing against the faulty revision finish cleanly.
- Subsequent requests immediately resolve against the restored revision.
- A `contract_rolled_back` audit event is emitted.

---

## 3. Cache Migration & Invalidation

ChainMcp implements strict cache key versioning ([ADR 0005](file:///Users/christopherpaul/projects/chain-mcp/docs/adr/0005-versioned-hashed-cache-keys.md)):

1. **Automatic Revision Partitioning:**
   - Every cache key hashes `contractRevision`, `tenantId`, `principalId`, and the authorization partition.
   - Deploying a new contract revision automatically produces misses for old cache entries without requiring a manual cache flush.
2. **Explicit Key Invalidation:**
   - Operators can invalidate a specific cached result using exact invocation arguments:
     ```ts
     await runtime.invalidateCachedResult("getPet", { petId: "123" }, context);
     ```
3. **Cache Engine Migration:**
   - When switching from memory to Redis (`@chainmcp/cache-redis`), configure the Redis connection string in `chainmcp.config.yaml` (`cache.provider: redis`).
   - Redis commands are isolated under key prefixes, preventing collisions with other application data.

---

## 4. Container Deployment Rollback

For containerized deployments generated using `chainmcp export`'s Docker templates:

1. **Immutable Image Tagging:**
   - Tag container images using the Git commit hash and generation manifest toolset hash:
     ```bash
     docker build -t chainmcp-server:git-<commit>-toolset-<hash> .
     ```
2. **Instant Rollback:**
   - Revert the container tag in your orchestrator (Kubernetes deployment or Docker Compose) to the previous image tag.
   - Because generated servers are stateless, rollbacks require zero database schema rollbacks or data migration.

---

## 5. Pre-Deployment Contract Diffing & CI/CD Gating (RM-12)

To prevent deploying breaking contract changes to MCP clients and AI agents, use `chainmcp diff` as a pre-commit or CI/CD gate.

### Breaking Change Taxonomy

Contract changes are classified into three deterministic tiers:

- **Breaking (`breaking`):**
  - Tool removed or renamed (via path + method matching).
  - New required input property added.
  - Existing input property removed.
  - Input property type narrowed or constraints tightened (`minimum` increased, `maximum` decreased, `minLength` increased, `maxLength` decreased, `pattern` added/changed).
  - Input enum values removed or restricted.
  - Required field removed from response schema.
  - Response field type changed incompatibly.
  - Authentication requirement added to previously unauthenticated tool.
  - Base URL origin changed.
- **Potentially Breaking (`potentially-breaking`):**
  - Existing optional input property became required.
  - Input property default value changed.
  - New enum value added to response payload.
  - Base URL path changed.
- **Non-Breaking (`non-breaking`):**
  - New tool added.
  - New optional input property added.
  - Required input property became optional.
  - Input type widened.
  - New enum value added to input property.
  - Description changed.
  - Authentication requirement relaxed to allow anonymous access.

### CI/CD Pipeline Gating

Fail the build if breaking changes are introduced against the production baseline:

```bash
# Exit code 1 on breaking changes (default behavior)
chainmcp diff --spec spec/openapi.yaml --against https://api.prod.example.com/openapi.yaml --fail-on breaking

# Stricter gate: fail on both breaking and potentially breaking changes
chainmcp diff --spec spec/openapi.yaml --against dist/compiled-tools.json --fail-on breaking+potential

# Backward-compatible flag
chainmcp diff --spec spec/openapi.yaml --against baseline.yaml --fail-on-breaking
```

### Machine-Readable Output

For automation and PR comments, emit machine-readable JSON:

```bash
chainmcp diff --spec spec/openapi.yaml --against dist/manifest.json --json --fail-on none
```

The output conforms to `schemaVersion: 1`:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "contractRevision": "rev_e72edc74404b7513",
  "sourceHash": "sha256:7afec59a8fdb28df...",
  "toolsetHash": "sha256:3d81b5e6d4b20761...",
  "hasChanges": true,
  "hasBreakingChanges": true,
  "hasPotentiallyBreakingChanges": false,
  "summary": {
    "breaking": 1,
    "potentiallyBreaking": 0,
    "nonBreaking": 0
  },
  "addedTools": [],
  "removedTools": [],
  "changedTools": ["listPets"],
  "unchangedTools": ["getPet"],
  "changes": [
    {
      "classification": "breaking",
      "code": "INPUT_REQUIRED_ADDED",
      "message": "New required input property 'apiKey' was added to tool 'listPets'",
      "tool": "listPets",
      "path": "inputSchema.properties.apiKey"
    }
  ],
  "breaking": [...],
  "potentiallyBreaking": [],
  "nonBreaking": []
}
```

---

## 6. PostgreSQL Schema Migrations

The PostgreSQL storage driver (`storage.driver: postgres`) applies an append-only
migration ledger (`chainmcp_schema_migrations`) on `init()` (ADR 0036). Each
migration runs in one transaction with its ledger row, a database-wide advisory
lock serializes replicas that start together, and applied migrations are
verified by SHA-256 checksum on every start.

### Upgrading

- Migrations run automatically; no extra step is required for a normal deploy.
- To apply them from a release job or init container instead, call
  `runPostgresMigrations(pool)` from `@chainmcp/storage` with a `pg` pool. It
  returns the versions applied (`[]` when none were pending).
- Existing databases adopt the ledger in place: migration 1 is the original
  idempotent schema, so tables and rows are untouched.
- Keep migrations backward compatible with replicas still on the previous
  release: add nullable columns or indexes first, backfill, and tighten later.

### Failure and rollback

| Error code                             | Meaning                                                | Action                                                                                       |
| -------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `POSTGRES_MIGRATION_FAILED`            | A migration's SQL failed and rolled back.              | Fix the migration (as a new version) or restore the backup.                                  |
| `POSTGRES_MIGRATION_CHECKSUM_MISMATCH` | An applied migration was edited.                       | Never edit applied migrations; append a new version. Restore the original SQL or the backup. |
| `POSTGRES_MIGRATION_UNKNOWN_VERSION`   | The database was migrated by a newer release.          | Deploy the matching application version.                                                     |
| `POSTGRES_MIGRATION_OUT_OF_ORDER`      | The ledger has a gap.                                  | Restore the database from a consistent backup.                                               |
| `POSTGRES_MIGRATION_LOCK_TIMEOUT`      | Another process held the advisory lock for 30 seconds. | Check for a stuck startup or long-running migration, then retry.                             |

The runner is forward-only. There are no down migrations: restore a backup or
ship a forward fix that is compatible with the release being restored. The
SQLite driver remains idempotent and unversioned; a SQLite file has no shared
fleet to coordinate.
