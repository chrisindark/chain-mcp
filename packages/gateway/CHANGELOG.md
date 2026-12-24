# @chainmcp/gateway

## 0.14.0

### Minor Changes

- aa53c12: Complete source intake persistence and editable bundle revisions: unbound spec sources with destination policy and derived contract names, persisted source revision history with activate/rollback and draft tool visibility, Studio revision store wiring and restart restore for sources/bundles, full editable bundle definitions with stale source-pin detection, revision and candidate diffs, latest-pin refresh previews, and Studio controls to reopen saved bundles, diff changes, and publish next versions. Record PostgreSQL 17.12/Supabase persistence and the zipped-export / managed-hosting roadmap.
- aa53c12: Serve each active bundle as an authenticated, bundle-scoped MCP endpoint on the Studio server (`/mcp/{tenant}/{bundleId}`) via a dynamic scoped gateway runtime; add connect and tools/list self-test APIs, remote Streamable HTTP snippets with `CHAINMCP_TOKEN` guidance, and Studio Connect MCP / Test tools/list panel actions.
- ab82647: Add bundle/revision telemetry attribution, additive storage migrations and filters, local Studio telemetry capture, bundle metrics/insights/compare APIs, and a Studio Insights panel with evidence-backed next-version suggestions applied through the existing composer/proposal flow.

### Patch Changes

- Updated dependencies [ab82647]
  - @chainmcp/core@0.14.0
  - @chainmcp/auth@0.14.0
  - @chainmcp/compiler@0.14.0
  - @chainmcp/executor@0.14.0
  - @chainmcp/server@0.14.0

## 0.13.0

### Minor Changes

- 8cf2c69: Complete the curated tool-bundle workflow: bundle preview with exact declarations and configured-tokenizer cost, HITL bundle proposals with diff/savings and approve/reject (`rejected` revision status), bundle-scoped snippets and `eject --bundle`, meta-MCP bundle tools, and the Studio **Bundles** panel (spec file/paste/URL intake, source inventory with duplicate detection, composer controls, live preview, direct/proposal publishing, revision lifecycle, and export).

### Patch Changes

- @chainmcp/auth@0.13.0
  - @chainmcp/compiler@0.13.0
  - @chainmcp/core@0.13.0
  - @chainmcp/executor@0.13.0
  - @chainmcp/server@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [ed42081]
  - @chainmcp/server@0.12.0
  - @chainmcp/auth@0.12.0
  - @chainmcp/compiler@0.12.0
  - @chainmcp/core@0.12.0
  - @chainmcp/executor@0.12.0

## 0.11.3

### Patch Changes

- Updated dependencies [2375a36]
  - @chainmcp/core@0.11.3
  - @chainmcp/auth@0.11.3
  - @chainmcp/compiler@0.11.3
  - @chainmcp/executor@0.11.3
  - @chainmcp/server@0.11.3

## 0.11.2

### Patch Changes

- Updated dependencies [2599c05]
  - @chainmcp/core@0.11.2
  - @chainmcp/auth@0.11.2
  - @chainmcp/compiler@0.11.2
  - @chainmcp/executor@0.11.2
  - @chainmcp/server@0.11.2

## 0.11.1

### Patch Changes

- Updated dependencies [c134a71]
  - @chainmcp/core@0.11.1
  - @chainmcp/auth@0.11.1
  - @chainmcp/compiler@0.11.1
  - @chainmcp/executor@0.11.1
  - @chainmcp/server@0.11.1

## 0.11.0

### Minor Changes

- 689f25b: Add curated multi-spec tool bundles (ADR 0038). `DynamicGateway.publishBundle` materializes a named selection of tools across contracts as the derived `bundle:<id>` contract with allowlist intersection, scope union, `maxTools`/collision/empty/oversized/missing-source guardrails, and rollback/disable through the existing revision machinery. The admin API exposes bundle publish, list, detail, activate, rollback, and disable routes, plus OpenAPI spec intake (`POST /api/v1/tenants/{tenant}/specs`) that compiles pasted, uploaded, or URL-fetched documents through the shared SSRF-protected loader and records non-active draft revisions with compiler diagnostics returned verbatim. `@chainmcp/executor` now exports that shared spec loader (re-exported unchanged by the CLI), and `DynamicGateway.publishContract` accepts an explicit `strict` compile flag.

### Patch Changes

- @chainmcp/auth@0.11.0
  - @chainmcp/compiler@0.11.0
  - @chainmcp/core@0.11.0
  - @chainmcp/executor@0.11.0
  - @chainmcp/server@0.11.0

## 0.10.0

### Patch Changes

- Updated dependencies [6f5f0a0]
  - @chainmcp/server@0.10.0
  - @chainmcp/auth@0.10.0
  - @chainmcp/compiler@0.10.0
  - @chainmcp/core@0.10.0
  - @chainmcp/executor@0.10.0

## 0.9.0

### Minor Changes

- 5e2b00b: Add first-class operator revision control for the shared gateway registry. `chainmcp gateway revisions|activate|rollback|disable` lists persisted revisions, changes the shared active pointer, and disables a contract, and `@chainmcp/gateway` exports `activateStoredRevision`/`rollbackStoredRevision`/`disableStoredRevision` with the same lifecycle and tool-name collision checks as `ContractRegistry`. Requires `revisionRegistry.enabled`; handlers and credentials are never persisted.
- 4f6a3f0: Add opt-in content-addressed contract revision IDs (ADR 0035). `revisionIds: "content"` on `DynamicGateway`/`ContractRegistry`, or top-level `revisionIds` in `gateway.config.yaml`, derives the revision ID from contract content and policy, so independently bootstrapped replicas converge on one ID and reuse each other's revision-partitioned cache entries. Republishing unchanged content is idempotent; the default `"process"` strategy is unchanged.
- 1df44e6: Add an opt-in persisted contract revision registry (ADR 0037). `DynamicGateway` accepts a `RevisionStore` and `revisionSyncIntervalMs`, and `KeyValueRevisionStore` stores revision records and active pointers through the existing `@chainmcp/storage` key-value layer. `syncRevisions()` applies another replica's activation, rollback, or disable to the local registry; executable handlers and upstream credentials stay process-local. `gateway.config.yaml` exposes `revisionRegistry.enabled`, `namespace`, and `syncIntervalMs`, requiring `revisionIds: "content"` and `storage.enabled: true`. The default remains a process-local registry.

### Patch Changes

- Updated dependencies [5c2a05f]
  - @chainmcp/server@0.9.0
  - @chainmcp/auth@0.9.0
  - @chainmcp/compiler@0.9.0
  - @chainmcp/core@0.9.0
  - @chainmcp/executor@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [4bf76a6]
  - @chainmcp/executor@0.8.0
  - @chainmcp/auth@0.8.0
  - @chainmcp/compiler@0.8.0
  - @chainmcp/core@0.8.0
  - @chainmcp/server@0.8.0

## 0.7.0

### Patch Changes

- @chainmcp/auth@0.7.0
  - @chainmcp/compiler@0.7.0
  - @chainmcp/core@0.7.0
  - @chainmcp/executor@0.7.0
  - @chainmcp/server@0.7.0

## 0.6.0

### Minor Changes

- Implement Milestone 12.2 (M12-2): Active MCP-to-MCP Proxy Mode with governance and W3C traceparent propagation.

  - Added `McpProxyAdapter` and `DynamicGateway.publishProxyContract()` in `@chainmcp/gateway` (ADR 0033).
  - Connects to external `stdio`, Streamable HTTP, and in-memory MCP servers, automatically discovering tools via `tools/list`.
  - Wraps proxied tools in ChainMcp's multi-tenant runtime governance (scope-based authorization, rate limiting, hashed caching for `cacheEligible` tools, and token budgeting/projection).
  - Injects standard W3C `traceparent` (`00-{traceId}-{spanId}-{flags}`) and correlation attributes (`tenant.id`, `principal.id`, `request.id`) into `params._meta` on upstream tool calls, enabling end-to-end distributed trace stitching with the `/v1/traces` OTLP sink.
  - Enforces SSRF destination policy allowlists on proxy URLs.
  - Added `gateway.close()` to cleanly shut down managed proxy client transports and subprocesses.

### Patch Changes

- Updated dependencies
  - @chainmcp/server@0.6.0
  - @chainmcp/auth@0.6.0
  - @chainmcp/compiler@0.6.0
  - @chainmcp/core@0.6.0
  - @chainmcp/executor@0.6.0

## 0.5.0

### Patch Changes

- @chainmcp/auth@0.5.0
  - @chainmcp/compiler@0.5.0
  - @chainmcp/core@0.5.0
  - @chainmcp/executor@0.5.0
  - @chainmcp/server@0.5.0

## 0.4.1

### Patch Changes

- Add MCP tool declaration snapshot regression gate (`pnpm snapshot:check`), container build & Trivy scanning workflow, weekly security cron audit, and Dependabot automation.
- Updated dependencies
  - @chainmcp/core@0.4.1
  - @chainmcp/auth@0.4.1
  - @chainmcp/compiler@0.4.1
  - @chainmcp/executor@0.4.1
  - @chainmcp/server@0.4.1

## 0.4.0

### Patch Changes

- @chainmcp/auth@0.4.0
  - @chainmcp/compiler@0.4.0
  - @chainmcp/core@0.4.0
  - @chainmcp/executor@0.4.0
  - @chainmcp/server@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies
  - @chainmcp/core@0.3.1
  - @chainmcp/auth@0.3.1
  - @chainmcp/compiler@0.3.1
  - @chainmcp/executor@0.3.1
  - @chainmcp/server@0.3.1

## 0.3.0

### Minor Changes

- 723c5dd: Make the dynamic gateway deployable with chainmcp gateway serve, gateway configuration schema, tools/list_changed notifications on publish/activate/disable/rollback, runnable deployment example, and multi-contract SDK end-to-end integration tests.
- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

- e543870: Implement Milestone 9: Dynamic gateway.

  - Versioned contract registry (`ContractRegistry`) managing immutable candidate, active, superseded, rolled-back, and disabled contract revisions.
  - `DynamicGateway` implementing `ToolRuntime` with `tenantMode: "multi-tenant"`.
  - Atomic runtime snapshot updates with mutex serialization, guaranteeing in-flight request continuity and zero downtime during reloads.
  - Per-contract network destination policies and upstream credential provider bindings.
  - Tool name collision rejection within revisions and across active contracts for the same tenant.
  - Rollback and revision disabling with structured, redacted audit event emissions.
  - Tenant discovery and invocation isolation, cache isolation, and end-to-end MCP protocol integration.

### Patch Changes

- 147ef5e: Implement Milestone 10: Stable 1.0 release gates and production readiness.

  - Public API review and interface stabilization across all workspace packages.
  - Supported version matrix published in `docs/supported-versions.md` covering Node.js (>=20.11, 20 & 22 LTS), operating systems, OpenAPI (3.0.x & 3.1.x), MCP TypeScript SDK v2, Redis (7+), and configuration version 1.
  - Security and dependency audit (`pnpm audit`) verified zero high or critical vulnerabilities; updated threat model and disposition in `docs/risk-register.md`.
  - Comprehensive load, resilience, and fault-injection test suites in `@chainmcp/core` and `@chainmcp/executor` verifying graceful degradation under cache/limiter outages, network drops, socket aborts, 5xx server errors, DNS failures, redirect loops, and in-flight cooperative cancellations (`AbortSignal`).
  - Migration and rollback procedures for standalone generated servers and the dynamic gateway in `docs/migration-and-rollback.md` and runtime troubleshooting in `docs/troubleshooting.md`.
  - CycloneDX 1.5 JSON Software Bill of Materials (SBOM) generator script (`scripts/generate-sbom.mjs`) and `pnpm sbom` command.
  - Automated release workflow in `.github/workflows/release.yml` with signed npm provenance (`--provenance`) and Changesets publishing.
  - Recorded ADR 0027: Stable 1.0 Release and Production Readiness.

- 5ea3ece: Add package metadata, READMEs, licenses, engines, homepage, and repository links across all workspace packages for npm distribution.
- Updated dependencies [180f2f0]
- Updated dependencies [26e83fe]
- Updated dependencies [723c5dd]
- Updated dependencies [180f2f0]
- Updated dependencies [99483c5]
- Updated dependencies [f51ff52]
- Updated dependencies [147ef5e]
- Updated dependencies [8df778b]
- Updated dependencies [805c5a4]
- Updated dependencies [1bb1a2a]
- Updated dependencies [5f3f111]
- Updated dependencies [c371655]
- Updated dependencies [c214e77]
- Updated dependencies [46e3b31]
- Updated dependencies [8252a3a]
- Updated dependencies [5477ae5]
- Updated dependencies [998b681]
- Updated dependencies [8df778b]
- Updated dependencies [5ea3ece]
- Updated dependencies [b64fd14]
- Updated dependencies [0097d0b]
- Updated dependencies [b64fd14]
- Updated dependencies [8c8483c]
  - @chainmcp/compiler@0.3.0
  - @chainmcp/executor@0.3.0
  - @chainmcp/server@0.3.0
  - @chainmcp/core@0.3.0
  - @chainmcp/auth@0.3.0

## 0.2.0

### Minor Changes

- 723c5dd: Make the dynamic gateway deployable with chainmcp gateway serve, gateway configuration schema, tools/list_changed notifications on publish/activate/disable/rollback, runnable deployment example, and multi-contract SDK end-to-end integration tests.
- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

- e543870: Implement Milestone 9: Dynamic gateway.

  - Versioned contract registry (`ContractRegistry`) managing immutable candidate, active, superseded, rolled-back, and disabled contract revisions.
  - `DynamicGateway` implementing `ToolRuntime` with `tenantMode: "multi-tenant"`.
  - Atomic runtime snapshot updates with mutex serialization, guaranteeing in-flight request continuity and zero downtime during reloads.
  - Per-contract network destination policies and upstream credential provider bindings.
  - Tool name collision rejection within revisions and across active contracts for the same tenant.
  - Rollback and revision disabling with structured, redacted audit event emissions.
  - Tenant discovery and invocation isolation, cache isolation, and end-to-end MCP protocol integration.

### Patch Changes

- 147ef5e: Implement Milestone 10: Stable 1.0 release gates and production readiness.

  - Public API review and interface stabilization across all workspace packages.
  - Supported version matrix published in `docs/supported-versions.md` covering Node.js (>=20.11, 20 & 22 LTS), operating systems, OpenAPI (3.0.x & 3.1.x), MCP TypeScript SDK v2, Redis (7+), and configuration version 1.
  - Security and dependency audit (`pnpm audit`) verified zero high or critical vulnerabilities; updated threat model and disposition in `docs/risk-register.md`.
  - Comprehensive load, resilience, and fault-injection test suites in `@chainmcp/core` and `@chainmcp/executor` verifying graceful degradation under cache/limiter outages, network drops, socket aborts, 5xx server errors, DNS failures, redirect loops, and in-flight cooperative cancellations (`AbortSignal`).
  - Migration and rollback procedures for standalone generated servers and the dynamic gateway in `docs/migration-and-rollback.md` and runtime troubleshooting in `docs/troubleshooting.md`.
  - CycloneDX 1.5 JSON Software Bill of Materials (SBOM) generator script (`scripts/generate-sbom.mjs`) and `pnpm sbom` command.
  - Automated release workflow in `.github/workflows/release.yml` with signed npm provenance (`--provenance`) and Changesets publishing.
  - Recorded ADR 0027: Stable 1.0 Release and Production Readiness.

- Updated dependencies [180f2f0]
- Updated dependencies [26e83fe]
- Updated dependencies [723c5dd]
- Updated dependencies [180f2f0]
- Updated dependencies
- Updated dependencies [99483c5]
- Updated dependencies [f51ff52]
- Updated dependencies [147ef5e]
- Updated dependencies [8df778b]
- Updated dependencies [805c5a4]
- Updated dependencies [1bb1a2a]
- Updated dependencies [5f3f111]
- Updated dependencies [c371655]
- Updated dependencies [c214e77]
- Updated dependencies [46e3b31]
- Updated dependencies [8252a3a]
- Updated dependencies [5477ae5]
- Updated dependencies [998b681]
- Updated dependencies [8df778b]
- Updated dependencies [0097d0b]
- Updated dependencies
- Updated dependencies [8c8483c]
  - @chainmcp/compiler@0.2.0
  - @chainmcp/executor@0.2.0
  - @chainmcp/server@0.2.0
  - @chainmcp/core@0.2.0
  - @chainmcp/auth@0.2.0
