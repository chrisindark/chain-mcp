# ChainMcp Roadmap

**Status:** pre-1.0 (`0.14.0`) — all active milestones and priority items are complete or explicitly deferred.
**History:** full per-item write-ups from the retired `PRIORITIES.md` and earlier `ROADMAP.md` remain available in git history.

This is the single source of truth for completed delivery, active work, and deferred items.

## Active queue

_No open implementation items._

New items enter this section only when at least one is true (see `CONTRIBUTING.md`):

1. Reproducible in this repository with a failing test.
2. Blocks the current vertical slice or runnable golden path.

Everything else stays in [`docs/risk-register.md`](docs/risk-register.md) with a re-evaluation trigger.

## Deferred — explicitly not part of this 1.0

Do not start these without a new decision and an ADR.

- **Managed hosting, domains, and billing (`P1-14`, deferred 2026-12-31).** The project and its own MCP servers are hosted separately, and beta users receive exported standalone server code (`P1-13`) to run their own MCP servers without paid managed hosting infrastructure.
- **Hosted SaaS control plane, usage metering, audit UI.** Out of scope for the self-hosted gateway/admin posture.
- **PostgreSQL HA operations beyond the driver.** `PostgresStorageDriver`, startup migrations (ADR 0036), content-addressed revisions (ADR 0035), persisted revision registry (ADR 0037), and the 3-replica CI load test (`docs/high-availability.md`) ship; automatic failover, cross-region topology, and session migration remain deferred.
- **OAuth authorization-code / refresh-token flows, token introspection, OIDC discovery, cross-process revocation.** Client-credentials grant only.
- **Per-tool approval gates / HITL for sensitive upstream calls.** HITL applies only to agent/admin curation proposals (`M14-4`), not every upstream invocation.
- **Binary/media streaming and non-JSON payloads.**
- **Orphaned process/container cleanup and multi-OS CI matrices.**

## Completed milestones (0–10)

| Milestone | Title                                     | Status   | Highlights                                                                                                                       |
| --------- | ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| M0        | Project foundation                        | Complete | Monorepo, `@chainmcp/core` & `@chainmcp/config`, lint/format/build/test, CI, Apache-2.0 license                                  |
| M1        | Core runtime                              | Complete | Tool registry, invocation pipeline, schema validation, auth/cache/rate-limit/metrics hooks, stage-aware errors, `AbortSignal`    |
| M2        | MCP server adapter                        | Complete | Official MCP SDK v2, stdio transport, bounded streaming serialization (`stringifyBounded`), safe error mapping, graceful close   |
| M3        | OpenAPI compiler                          | Complete | OpenAPI 3.0/3.1 parsing, local `$ref` & `allOf`, deterministic manifest/hashes, `@chainmcp/executor` SSRF + DNS pinning          |
| M4        | Smart caching and token accounting        | Complete | Read-only hashed partitioned caching, in-memory & Redis adapters, field projection, token budget measurement                     |
| M5        | Authentication and rate limiting          | Complete | Inbound bearer/API-key/JWT + Supabase JWKS verifier, upstream OAuth client credentials, in-memory & Redis rate limiting          |
| M6        | JSON navigation, logging, and analytics   | Complete | Handle-based JSON pagination/filtering, redacted structured logging, OpenTelemetry API instrumentation                           |
| M7        | Generated servers                         | Complete | `chainmcp init` / `export`, deterministic standalone TypeScript projects, Inspector conformance tests                            |
| M8        | Tool sources and code-first authoring     | Complete | `@chainmcp/authoring` Zod-based `defineTool`, remote/file spec loader with SSRF pinning                                          |
| M9        | Dynamic gateway                           | Complete | `@chainmcp/gateway` multi-tenant `DynamicGateway`, revision activation/rollback/disable, HTTP/SSE server                         |
| M10       | Stable release tooling & multi-replica HA | Gates ok | Release tooling, SBOM, provenance, Postgres driver + migrations (ADR 0034–0037), 3-replica HA CI suite (`RELEASES.md` gates 1.0) |

## Completed priorities & post-10 milestones

### P0 — Blockers (all done)

| ID    | Title                                                             | Date       |
| ----- | ----------------------------------------------------------------- | ---------- |
| P0-1  | Make generated projects installable from a local clone            | 2026-11-03 |
| P0-2  | Stop hardcoding the version in generated projects                 | 2026-11-03 |
| P0-3  | Verify build artifact at startup; stop recompiling the spec       | 2026-11-04 |
| P0-4  | Keep secrets out of `chainmcp.config.yaml`                        | 2026-11-03 |
| P0-5  | Make HTTP shutdown actually graceful                              | 2026-11-04 |
| P0-6  | Fail closed when a JWT has no tenant                              | 2026-11-04 |
| P0-7  | Remove default wildcard CORS on HTTP                              | 2026-11-04 |
| P0-8  | Make documentation match the code                                 | 2026-11-04 |
| P0-9  | Gracefully degrade on unsupported union schemas (`anyOf`/`oneOf`) | 2026-11-05 |
| P0-10 | Clarify large-response caps vs. pagination                        | 2026-11-05 |

### P1 — Production credibility (all done except deferred P1-14)

| ID    | Title                                                                    | Date       | Status   |
| ----- | ------------------------------------------------------------------------ | ---------- | -------- |
| P1-1  | `tools/list` pagination                                                  | 2026-11-05 | done     |
| P1-2  | Connect JSON navigation to result handles                                | 2026-11-05 | done     |
| P1-3  | Allow exact token measurement                                            | 2026-11-05 | done     |
| P1-4  | Measure coverage and gate it in CI                                       | 2026-11-05 | done     |
| P1-5  | Add a readiness probe                                                    | 2026-11-05 | done     |
| P1-6  | Fix local-clone quick start end to end                                   | 2026-11-05 | done     |
| P1-7  | First-class gateway revision CLI (`gateway revisions/activate/rollback`) | 2026-12-09 | done     |
| P1-8  | Disable a contract from the shared registry (`gateway disable`)          | 2026-12-09 | done     |
| P1-9  | Pre-1.0 documentation audit matching shipped code                        | 2026-12-09 | done     |
| P1-10 | Curated multi-spec tool bundles (ADR 0038)                               | 2026-12-23 | done     |
| P1-11 | Source intake, binding lifecycle, persisted configuration                | 2026-12-23 | done     |
| P1-12 | Saved bundle configuration and editable next versions                    | 2026-12-23 | done     |
| P1-13 | Packaged, self-hosted MCP server export (zip)                            | 2026-12-23 | done     |
| P1-14 | Managed hosting, domains, and billing                                    | 2026-12-31 | deferred |
| P1-15 | Bundle-scoped MCP serving and Studio connect panel                       | 2026-12-23 | done     |
| P1-16 | Bundle/revision metrics and next-version feedback loop                   | 2026-12-23 | done     |

### P2 — Hardening & completeness (all done)

| ID    | Title                                                                | Date       |
| ----- | -------------------------------------------------------------------- | ---------- |
| P2-0  | Make CI report the truth and stop failing on toolchain drift         | 2026-11-05 |
| P2-1  | MCP remote-client auth interoperability (RFC 9728, JWKS rotation)    | 2026-11-05 |
| P2-2  | OpenTelemetry exporter honesty (removed unused endpoint key)         | 2026-11-05 |
| P2-3  | Bounded retries and per-host circuit breaking (idempotent only)      | 2026-11-05 |
| P2-4  | Container and deployment hardening (Node 22 Alpine, `HEALTHCHECK`)   | 2026-11-05 |
| P2-5  | Document persistence constraints for gateway/descriptor revisions    | 2026-11-05 |
| P2-6  | CLI operational commands (`chainmcp doctor`, `config explain`)       | 2026-11-05 |
| P2-7  | Publishing metadata for all workspace packages                       | 2026-11-06 |
| P2-8  | Lock down `docs/supported-versions.md` pre-1.0 posture               | 2026-11-05 |
| P2-9  | CI schema snapshot gate, Docker/Trivy scan, weekly audit, Dependabot | 2026-11-07 |
| P2-10 | CI cross-repo parity, `docs:links` guard, workflow/action pinning    | 2026-12-29 |

### Milestones 11–14 — Storage, telemetry, Studio, and Meta-MCP (all done)

| ID    | Title                                                                      | Date       |
| ----- | -------------------------------------------------------------------------- | ---------- |
| M11-1 | Scaffold `@chainmcp/storage` (memory & SQLite WAL drivers)                 | 2026-11-07 |
| M11-2 | Wire `@chainmcp/storage` into runtime, admin, config, and CLI              | 2026-11-07 |
| M12-1 | Lightweight OTLP/HTTP ingestion sink with GenAI/MCP metric derivation      | 2026-11-10 |
| M12-2 | Active MCP-to-MCP proxy mode with governance & W3C `traceparent`           | 2026-11-11 |
| M13-1 | Web Studio foundation & embedded admin console (`chainmcp studio`)         | 2026-11-11 |
| M13-2 | Visual tool curation, endpoint filtering & bidirectional config sync       | 2026-11-11 |
| M13-3 | Interactive projection playground with live test-firing & token diffs      | 2026-11-11 |
| M13-4 | Live shield & OTel observability dashboard from SQLite WAL storage         | 2026-11-11 |
| M13-5 | One-click client export snippets with secret redaction                     | 2026-11-11 |
| M14-1 | Stage in gateway, eject to standalone (`chainmcp eject`)                   | 2026-11-16 |
| M14-2 | Agent-callable Meta-MCP server (`chainmcp agent-server`)                   | 2026-11-16 |
| M14-3 | Telemetry-driven diagnostics & optimization hints (`chainmcp diagnostics`) | 2026-11-16 |
| M14-4 | Human-in-the-loop (HITL) approval gates for agent proposals                | 2026-11-16 |

## Cross-cutting acceptance criteria

- **Protocol conformance:** server-mode changes exercised by an MCP client; generated servers pass Inspector conformance (`pnpm conformance:inspector`).
- **Determinism:** identical contract + compiler version produce byte-identical output and a deterministic toolset hash.
- **No blocking I/O:** runtime paths stay async (enforced by `chainmcp/no-blocking-io`).
- **Outbound safety:** host allowlisting, private/link-local/metadata range blocking, redirect revalidation, and bounded time/size caps.
- **Bounded serialization:** response caps enforced during streaming serialization (`stringifyBounded`).

## Definition of done

1. Implementation matches scope, with input validation and positive/negative/security-boundary tests.
2. `pnpm check` and `pnpm docs:check` pass from the repository root.
3. Public docs (`README.md`, `CONFIGURATION.md`, `API_REFERENCE.md`, `docs/limitations.md`, `CHANGELOG.md`) are updated where behavior changed.
4. Compatibility impact (breaking / additive / internal) and any deferred sub-item are recorded here.
5. Actual verification output is reported, not summarized.
