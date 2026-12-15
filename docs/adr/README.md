# Architecture Decision Records

Record significant architectural decisions here.

Each ADR should include:

- Number and title.
- Status: proposed, accepted, superseded, or rejected.
- Context and problem.
- Decision.
- Alternatives considered.
- Consequences and trade-offs.
- Security implications.
- Follow-up actions.

Create an ADR before making a substantial change to public APIs, tenant isolation, transports, persistence, or runtime architecture.

## Records

| ADR                                                     | Title                                       | Status   |
| ------------------------------------------------------- | ------------------------------------------- | -------- |
| [0001](0001-typescript-monorepo.md)                     | TypeScript and pnpm monorepo                | accepted |
| [0002](0002-shared-runtime.md)                          | Shared runtime for both delivery modes      | accepted |
| [0003](0003-cache-isolation.md)                         | Mandatory cache isolation                   | accepted |
| [0004](0004-transport-strategy.md)                      | MCP transport strategy                      | accepted |
| [0005](0005-versioned-hashed-cache-keys.md)             | Versioned, hashed cache keys                | accepted |
| [0006](0006-stage-aware-policy-errors.md)               | Stage-aware policy adapter errors           | accepted |
| [0007](0007-wall-clock-and-monotonic-duration.md)       | Wall clock and monotonic duration           | accepted |
| [0008](0008-mcp-authorization-mapping.md)               | MCP authorization mapping                   | accepted |
| [0009](0009-mcp-sdk-v2-packages.md)                     | MCP SDK v2 package split and pin            | accepted |
| [0010](0010-runtime-cache-eligibility.md)               | Runtime cache eligibility and binding       | accepted |
| [0011](0011-token-measurement-labeling.md)              | Token measurement labeling                  | accepted |
| [0012](0012-output-projection-and-token-budgets.md)     | Output projection and token budgets         | accepted |
| [0013](0013-declarative-field-projection.md)            | Declarative field projection                | accepted |
| [0014](0014-redis-cache-adapter.md)                     | Optional Redis cache adapter                | accepted |
| [0015](0015-openapi-compiler-slice.md)                  | OpenAPI compiler slice and manifests        | accepted |
| [0016](0016-response-metadata-and-composition.md)       | Response metadata and object allOf          | accepted |
| [0017](0017-authentication-policy-mapping.md)           | Explicit authentication policy mapping      | accepted |
| [0018](0018-upstream-executor.md)                       | Upstream executor and outbound policy       | accepted |
| [0019](0019-tool-sources-and-code-first-authoring.md)   | Tool sources and code-first authoring       | accepted |
| [0020](0020-bounded-schema-constraints.md)              | Bounded schema constraint validation        | accepted |
| [0021](0021-authentication-and-rate-limiting.md)        | Authentication and rate limiting            | accepted |
| [0022](0022-configuration-wiring-auth-rate-limit.md)    | Configuration wiring for auth and rate      | accepted |
| [0023](0023-json-navigation-logging-analytics.md)       | JSON navigation, logging, analytics         | accepted |
| [0024](0024-cli-and-generated-servers.md)               | CLI and portable generated servers          | accepted |
| [0025](0025-tool-sources-and-code-first-authoring.md)   | Tool sources and code-first authoring       | accepted |
| [0026](0026-dynamic-gateway-architecture.md)            | Dynamic gateway architecture                | accepted |
| [0027](0027-stable-release-and-production-readiness.md) | Stable 1.0 release & production readiness   | accepted |
| [0028](0028-declarative-http-tool-descriptors.md)       | Versioned declarative HTTP tool descriptors | accepted |
| [0029](0029-self-hosted-declarative-admin.md)           | Self-hosted declarative admin surface       | accepted |
| [0030](0030-descriptor-persistence-and-rollback.md)     | Descriptor persistence and rollback         | accepted |
| [0031](0031-storage-package-and-persistence.md)         | Unified persistence and storage drivers     | accepted |
| [0032](0032-universal-mcp-telemetry-and-otlp-sink.md)   | Universal telemetry & OTLP ingestion sink   | accepted |
| [0033](0033-active-mcp-proxy-mode.md)                   | Active MCP proxy & traceparent propagation  | accepted |
| [0034](0034-postgres-storage-driver.md)                 | PostgreSQL storage driver                   | accepted |
| [0035](0035-shared-contract-revision-identity.md)       | Shared contract revision identity           | accepted |
| [0036](0036-versioned-postgres-schema-migrations.md)    | Versioned PostgreSQL schema migrations      | accepted |
| [0037](0037-shared-contract-revision-registry.md)       | Persisted shared contract revision registry | accepted |
| [0038](0038-curated-tool-bundles.md)                    | Curated multi-spec tool bundles             | accepted |

ADRs 0001–0003 were recorded retroactively from existing documentation and
implementation. They describe decisions already reflected in the project, not
new commitments. Mark new decisions as proposed until reviewed.

ADRs 0005–0007, 0009–0018, 0020–0023, and 0038 were ratified as accepted on
2026-12-15 after an implementation audit; open follow-up items remain tracked
in each ADR and in `PRIORITIES.md` / `docs/limitations.md`.
