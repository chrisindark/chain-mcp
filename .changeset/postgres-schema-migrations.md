---
"@chainmcp/storage": minor
---

Add a versioned PostgreSQL schema migration runner (ADR 0036). `init()` applies an append-only ledger (`chainmcp_schema_migrations`) under a PostgreSQL advisory lock, records each migration atomically with a SHA-256 checksum, and verifies applied migrations on every start; the original schema is migration 1, so existing databases adopt the ledger in place. `runPostgresMigrations(pool)` is exported for release jobs or init containers. Applied migrations are immutable and there are no down migrations; SQLite remains unversioned.
