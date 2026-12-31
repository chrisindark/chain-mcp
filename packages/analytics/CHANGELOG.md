# @chainmcp/analytics

## 0.14.0

### Minor Changes

- ab82647: Add bundle/revision telemetry attribution, additive storage migrations and filters, local Studio telemetry capture, bundle metrics/insights/compare APIs, and a Studio Insights panel with evidence-backed next-version suggestions applied through the existing composer/proposal flow.

### Patch Changes

- Updated dependencies [ab82647]
  - @chainmcp/core@0.14.0
  - @chainmcp/storage@0.14.0

## 0.13.0

### Patch Changes

- @chainmcp/core@0.13.0
  - @chainmcp/storage@0.13.0

## 0.12.0

### Patch Changes

- @chainmcp/core@0.12.0
  - @chainmcp/storage@0.12.0

## 0.11.3

### Patch Changes

- Updated dependencies [2375a36]
  - @chainmcp/core@0.11.3
  - @chainmcp/storage@0.11.3

## 0.11.2

### Patch Changes

- Updated dependencies [2599c05]
  - @chainmcp/core@0.11.2
  - @chainmcp/storage@0.11.2

## 0.11.1

### Patch Changes

- Updated dependencies [c134a71]
  - @chainmcp/core@0.11.1
  - @chainmcp/storage@0.11.1

## 0.11.0

### Patch Changes

- @chainmcp/core@0.11.0
  - @chainmcp/storage@0.11.0

## 0.10.0

### Patch Changes

- @chainmcp/core@0.10.0
  - @chainmcp/storage@0.10.0

## 0.9.0

### Patch Changes

- 4ba84cb: Raise analytics and CLI test coverage above the committed P1-4 floors so the CI coverage gate passes. Analytics now covers the console sink's pretty/default/fallback writers, `MemorySink` clear/find, asynchronous `MultiSink` rejection isolation, the MCP-method and GenAI span selectors, error/cache/token attribute mapping, and malformed OTLP envelopes. The CLI covers caller-abort during a remote spec fetch. Tests only; no runtime behavior changed.
- Updated dependencies [bd79acc]
- Updated dependencies [f711a16]
- Updated dependencies [5c2a05f]
  - @chainmcp/storage@0.9.0
  - @chainmcp/core@0.9.0

## 0.8.0

### Minor Changes

- 8d363c1: Telemetry-driven diagnostics & automated optimization hints:

  - Add `analyzeTelemetryDiagnostics` engine in `@chainmcp/analytics` to analyze MCP tool invocations, token payloads, latency percentiles, and cache performance.
  - Automated optimization hints detect token bloat (>2,000 tokens default) and propose specific projection filters (excluding verbose fields or including essential keys), detect cache candidates on high-frequency idempotent GET requests, flag slow upstream endpoints (>1,500ms p95 latency), and alert on elevated error rates (>5%).
  - Enforce security invariants refusing to recommend caching on mutation operations (POST/PUT/PATCH/DELETE) and maintaining tenant boundary isolation.
  - Add `chainmcp_get_diagnostics` meta-tool to `@chainmcp/admin` agent tools, plus `/api/v1/diagnostics` API endpoints and Web Studio visualization panel.
  - Add `chainmcp diagnostics` CLI command supporting text and JSON output modes, custom token bloat thresholds, time windows, and tenant/contract/tool filters.

### Patch Changes

- @chainmcp/core@0.8.0
  - @chainmcp/storage@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [984d136]
  - @chainmcp/storage@0.7.0
  - @chainmcp/core@0.7.0

## 0.6.0

### Minor Changes

- Implement Milestone 12.1 (M12-1): Universal MCP Telemetry & lightweight OTLP/HTTP Ingestion Sink.

  - Added `OtlpIngestionSink`, `createOtlpHttpHandler`, and `deriveMetricsFromSpans` in `@chainmcp/analytics`.
  - Support standard OTLP/JSON payloads on `POST /v1/traces` and `POST /v1/metrics`.
  - Maps GenAI semantic conventions (`gen_ai.usage.*`, `gen_ai.request.model`) and MCP conventions (`tool.name`, `mcp.tool_name`, `outcome`, `tenant.id`) into ChainMcp runtime events.
  - Asynchronously persists `TelemetryEvent`s to `@chainmcp/storage` (`TelemetryRingBuffer`) in WAL mode or memory while delivering synchronous metrics in <5ms.
  - Mounted into `@chainmcp/server` via `HttpServeOptions.otlpHandler`.
  - Added `openTelemetry.ingestion` configuration and `createOtlpIngestionSinkFromConfig` to `@chainmcp/config`.

### Patch Changes

- @chainmcp/core@0.6.0
  - @chainmcp/storage@0.6.0

## 0.5.0

### Patch Changes

- @chainmcp/core@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies
  - @chainmcp/core@0.4.1

## 0.4.0

### Patch Changes

- @chainmcp/core@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies
  - @chainmcp/core@0.3.1

## 0.3.0

### Minor Changes

- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

- 8252a3a: Implement Milestone 6: JSON navigation, structured logging, and analytics.

  - Add `@chainmcp/json-navigation` with bounded JSON path selection, shape inspection, pagination, declarative filtering, and MCP tool definitions.
  - Add portable `Logger`, `LogLevel`, `LogRecord`, and `LogCorrelationContext` interfaces to `@chainmcp/core` and integrate correlated lifecycle logging in `InMemoryToolRuntime`.
  - Add `@chainmcp/analytics` with `createLogger`, multi-sink routing (`ConsoleSink`, `MemorySink`, `MultiSink`), case-insensitive secret scrubbing, token pattern redaction, default request/response body exclusion, dedicated security `auditSink`, OpenTelemetry metrics (`OpenTelemetryMetricsSink`) and tracing (`ToolTracer`), and `RollingAnalyticsAggregator`.
  - Add `logging`, `jsonNavigation`, and `analytics` schemas and wiring helpers to `@chainmcp/config`.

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
- Updated dependencies [99483c5]
- Updated dependencies [f51ff52]
- Updated dependencies [147ef5e]
- Updated dependencies [8df778b]
- Updated dependencies [805c5a4]
- Updated dependencies [1bb1a2a]
- Updated dependencies [5f3f111]
- Updated dependencies [c371655]
- Updated dependencies [c214e77]
- Updated dependencies [8252a3a]
- Updated dependencies [998b681]
- Updated dependencies [8df778b]
- Updated dependencies [5ea3ece]
  - @chainmcp/core@0.3.0

## 0.2.0

### Minor Changes

- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

- 8252a3a: Implement Milestone 6: JSON navigation, structured logging, and analytics.

  - Add `@chainmcp/json-navigation` with bounded JSON path selection, shape inspection, pagination, declarative filtering, and MCP tool definitions.
  - Add portable `Logger`, `LogLevel`, `LogRecord`, and `LogCorrelationContext` interfaces to `@chainmcp/core` and integrate correlated lifecycle logging in `InMemoryToolRuntime`.
  - Add `@chainmcp/analytics` with `createLogger`, multi-sink routing (`ConsoleSink`, `MemorySink`, `MultiSink`), case-insensitive secret scrubbing, token pattern redaction, default request/response body exclusion, dedicated security `auditSink`, OpenTelemetry metrics (`OpenTelemetryMetricsSink`) and tracing (`ToolTracer`), and `RollingAnalyticsAggregator`.
  - Add `logging`, `jsonNavigation`, and `analytics` schemas and wiring helpers to `@chainmcp/config`.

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
- Updated dependencies [8252a3a]
- Updated dependencies [998b681]
- Updated dependencies [8df778b]
  - @chainmcp/core@0.2.0
