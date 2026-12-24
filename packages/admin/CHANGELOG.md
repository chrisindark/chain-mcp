# @chainmcp/admin

## 0.14.0

### Minor Changes

- aa53c12: Complete source intake persistence and editable bundle revisions: unbound spec sources with destination policy and derived contract names, persisted source revision history with activate/rollback and draft tool visibility, Studio revision store wiring and restart restore for sources/bundles, full editable bundle definitions with stale source-pin detection, revision and candidate diffs, latest-pin refresh previews, and Studio controls to reopen saved bundles, diff changes, and publish next versions. Record PostgreSQL 17.12/Supabase persistence and the zipped-export / managed-hosting roadmap.
- 0fb6e94: Add Studio bundle self-hosted zip export: a `bundleExporter` hook and authenticated export route, standalone archive generator with materialized OpenAPI sources, descriptors, manifest artifacts, Dockerfile, env placeholders and deployment README, connect-panel export/self-hosted snippets, and a Download self-hosted zip action.
- aa53c12: Serve each active bundle as an authenticated, bundle-scoped MCP endpoint on the Studio server (`/mcp/{tenant}/{bundleId}`) via a dynamic scoped gateway runtime; add connect and tools/list self-test APIs, remote Streamable HTTP snippets with `CHAINMCP_TOKEN` guidance, and Studio Connect MCP / Test tools/list panel actions.
- ab82647: Add bundle/revision telemetry attribution, additive storage migrations and filters, local Studio telemetry capture, bundle metrics/insights/compare APIs, and a Studio Insights panel with evidence-backed next-version suggestions applied through the existing composer/proposal flow.

### Patch Changes

- Updated dependencies [aa53c12]
- Updated dependencies [aa53c12]
- Updated dependencies [ab82647]
  - @chainmcp/gateway@0.14.0
  - @chainmcp/core@0.14.0
  - @chainmcp/storage@0.14.0
  - @chainmcp/analytics@0.14.0
  - @chainmcp/auth@0.14.0
  - @chainmcp/compiler@0.14.0
  - @chainmcp/config@0.14.0
  - @chainmcp/declarative@0.14.0
  - @chainmcp/executor@0.14.0
  - @chainmcp/server@0.14.0

## 0.13.0

### Minor Changes

- 8cf2c69: Complete the curated tool-bundle workflow: bundle preview with exact declarations and configured-tokenizer cost, HITL bundle proposals with diff/savings and approve/reject (`rejected` revision status), bundle-scoped snippets and `eject --bundle`, meta-MCP bundle tools, and the Studio **Bundles** panel (spec file/paste/URL intake, source inventory with duplicate detection, composer controls, live preview, direct/proposal publishing, revision lifecycle, and export).

### Patch Changes

- Updated dependencies [8cf2c69]
  - @chainmcp/gateway@0.13.0
  - @chainmcp/analytics@0.13.0
  - @chainmcp/auth@0.13.0
  - @chainmcp/compiler@0.13.0
  - @chainmcp/config@0.13.0
  - @chainmcp/core@0.13.0
  - @chainmcp/declarative@0.13.0
  - @chainmcp/executor@0.13.0
  - @chainmcp/storage@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [ed42081]
  - @chainmcp/config@0.12.0
  - @chainmcp/gateway@0.12.0
  - @chainmcp/analytics@0.12.0
  - @chainmcp/auth@0.12.0
  - @chainmcp/compiler@0.12.0
  - @chainmcp/core@0.12.0
  - @chainmcp/declarative@0.12.0
  - @chainmcp/executor@0.12.0
  - @chainmcp/storage@0.12.0

## 0.11.3

### Patch Changes

- Updated dependencies [2375a36]
  - @chainmcp/core@0.11.3
  - @chainmcp/analytics@0.11.3
  - @chainmcp/auth@0.11.3
  - @chainmcp/compiler@0.11.3
  - @chainmcp/config@0.11.3
  - @chainmcp/declarative@0.11.3
  - @chainmcp/executor@0.11.3
  - @chainmcp/gateway@0.11.3
  - @chainmcp/storage@0.11.3

## 0.11.2

### Patch Changes

- Updated dependencies [2599c05]
  - @chainmcp/core@0.11.2
  - @chainmcp/analytics@0.11.2
  - @chainmcp/auth@0.11.2
  - @chainmcp/compiler@0.11.2
  - @chainmcp/config@0.11.2
  - @chainmcp/declarative@0.11.2
  - @chainmcp/executor@0.11.2
  - @chainmcp/gateway@0.11.2
  - @chainmcp/storage@0.11.2

## 0.11.1

### Patch Changes

- Updated dependencies [c134a71]
  - @chainmcp/core@0.11.1
  - @chainmcp/analytics@0.11.1
  - @chainmcp/auth@0.11.1
  - @chainmcp/compiler@0.11.1
  - @chainmcp/config@0.11.1
  - @chainmcp/declarative@0.11.1
  - @chainmcp/executor@0.11.1
  - @chainmcp/gateway@0.11.1
  - @chainmcp/storage@0.11.1

## 0.11.0

### Minor Changes

- 689f25b: Add curated multi-spec tool bundles (ADR 0038). `DynamicGateway.publishBundle` materializes a named selection of tools across contracts as the derived `bundle:<id>` contract with allowlist intersection, scope union, `maxTools`/collision/empty/oversized/missing-source guardrails, and rollback/disable through the existing revision machinery. The admin API exposes bundle publish, list, detail, activate, rollback, and disable routes, plus OpenAPI spec intake (`POST /api/v1/tenants/{tenant}/specs`) that compiles pasted, uploaded, or URL-fetched documents through the shared SSRF-protected loader and records non-active draft revisions with compiler diagnostics returned verbatim. `@chainmcp/executor` now exports that shared spec loader (re-exported unchanged by the CLI), and `DynamicGateway.publishContract` accepts an explicit `strict` compile flag.

### Patch Changes

- Updated dependencies [689f25b]
  - @chainmcp/gateway@0.11.0
  - @chainmcp/analytics@0.11.0
  - @chainmcp/auth@0.11.0
  - @chainmcp/compiler@0.11.0
  - @chainmcp/config@0.11.0
  - @chainmcp/core@0.11.0
  - @chainmcp/declarative@0.11.0
  - @chainmcp/executor@0.11.0
  - @chainmcp/storage@0.11.0

## 0.10.0

### Patch Changes

- @chainmcp/gateway@0.10.0
  - @chainmcp/analytics@0.10.0
  - @chainmcp/auth@0.10.0
  - @chainmcp/compiler@0.10.0
  - @chainmcp/config@0.10.0
  - @chainmcp/core@0.10.0
  - @chainmcp/declarative@0.10.0
  - @chainmcp/executor@0.10.0
  - @chainmcp/storage@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [4ba84cb]
- Updated dependencies [5e2b00b]
- Updated dependencies [bd79acc]
- Updated dependencies [f711a16]
- Updated dependencies [4f6a3f0]
- Updated dependencies [1df44e6]
- Updated dependencies [5c2a05f]
  - @chainmcp/analytics@0.9.0
  - @chainmcp/gateway@0.9.0
  - @chainmcp/storage@0.9.0
  - @chainmcp/config@0.9.0
  - @chainmcp/auth@0.9.0
  - @chainmcp/compiler@0.9.0
  - @chainmcp/core@0.9.0
  - @chainmcp/declarative@0.9.0
  - @chainmcp/executor@0.9.0

## 0.8.0

### Minor Changes

- c178d6d: Agent-callable Meta-MCP server (`chainmcp agent-server`):

  - Add `createMetaMcpTools` to `@chainmcp/admin` exposing 11 agent-callable meta tools (`chainmcp_list_contracts`, `chainmcp_inspect_contract`, `chainmcp_inspect_tools`, `chainmcp_curate_tool`, `chainmcp_configure_projection`, `chainmcp_configure_cache`, `chainmcp_test_tool`, `chainmcp_compile_spec`, `chainmcp_publish_revision`, `chainmcp_list_revisions`, `chainmcp_rollback_revision`) with strict input schemas and tenant boundary isolation.
  - Enforce security invariants preventing caching on mutation methods (POST/PUT/PATCH/DELETE) and preventing disabling all tools.
  - Add `chainmcp agent-server` CLI command with stdio and HTTP transports for Claude, Cursor, and Gemini coding agents to inspect, curate, test, and tune running ChainMcp deployments.

- a8ebc4c: Human-in-the-Loop (HITL) approval gates for agent proposals:

  - Add proposal lifecycle (`draft` | `proposal` | `rejected` | `active` | `superseded`) to `@chainmcp/admin` with durable storage across Memory, File, and SQLite WAL drivers.
  - Implement `computeProposalDiffAndSavings` to calculate deep tool-level diffs (enabled/disabled status, description, field projection, cache TTL) and estimate LLM context token savings per tool call.
  - Support `requireApproval` option in `createMetaMcpTools`: when enabled (default in `chainmcp agent-server`), agent self-improvement mutations produce proposals rather than mutating active gateway runtime state.
  - Expose `chainmcp_submit_proposal` and `chainmcp_list_proposals` meta-tools for explicit proposal submission and inspection.
  - Add REST endpoints `/api/v1/proposals`, `/api/v1/tenants/:tenant/contracts/:contract/proposals`, `/approve`, and `/reject` with full audit trail logging (`admin_proposal_created`, `admin_proposal_approved`, `admin_proposal_rejected`).
  - Add "Agent Proposals & HITL Approval Gates" section to Web Studio with live diff review, token savings estimation, and one-click "Approve & Publish" or "Reject" buttons.
  - Add `chainmcp proposals` CLI command with `list`, `diff <revisionId>`, `approve <revisionId>`, and `reject <revisionId>` subcommands, terminal diff rendering, and `--json` support.

- 8d363c1: Telemetry-driven diagnostics & automated optimization hints:

  - Add `analyzeTelemetryDiagnostics` engine in `@chainmcp/analytics` to analyze MCP tool invocations, token payloads, latency percentiles, and cache performance.
  - Automated optimization hints detect token bloat (>2,000 tokens default) and propose specific projection filters (excluding verbose fields or including essential keys), detect cache candidates on high-frequency idempotent GET requests, flag slow upstream endpoints (>1,500ms p95 latency), and alert on elevated error rates (>5%).
  - Enforce security invariants refusing to recommend caching on mutation operations (POST/PUT/PATCH/DELETE) and maintaining tenant boundary isolation.
  - Add `chainmcp_get_diagnostics` meta-tool to `@chainmcp/admin` agent tools, plus `/api/v1/diagnostics` API endpoints and Web Studio visualization panel.
  - Add `chainmcp diagnostics` CLI command supporting text and JSON output modes, custom token bloat thresholds, time windows, and tenant/contract/tool filters.

### Patch Changes

- Updated dependencies [4bf76a6]
- Updated dependencies [8d363c1]
  - @chainmcp/executor@0.8.0
  - @chainmcp/analytics@0.8.0
  - @chainmcp/config@0.8.0
  - @chainmcp/declarative@0.8.0
  - @chainmcp/gateway@0.8.0
  - @chainmcp/auth@0.8.0
  - @chainmcp/compiler@0.8.0
  - @chainmcp/core@0.8.0
  - @chainmcp/storage@0.8.0

## 0.7.0

### Minor Changes

- 93822a8: Add one-click client export snippets with secret redaction (M13-5):

  - `@chainmcp/admin`: Added `generateClientExportSnippets()` and client snippet types generating ready-to-paste configurations for Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), and Claude Code CLI for both `stdio` and `sse` transports with OS path guidance.
  - `@chainmcp/admin`: Enforced complete secret redaction via `@chainmcp/config`'s `redactConfigSecrets` and deep object sanitization, ensuring zero credential leakage in snippets and environment instructions.
  - `@chainmcp/admin`: Exposed `GET /api/v1/export/snippets` and `GET /api/v1/tenants/{tenant}/contracts/{contract}/snippets` endpoints with transport, server name, and SSE URL options.
  - `@chainmcp/admin`: Added Client Export Snippets interactive card in Web Studio UI with client tabs (Claude Desktop, Cursor, Claude Code CLI), transport selection, live snippet preview, clipboard copy with visual feedback, and environment variable setup guides.
  - `@chainmcp/cli`: Updated Web Studio to pass configuration AST to admin for snippet generation and added integration tests for snippets endpoints and Web Studio UI components.

- ef31d58: Add Web Studio foundation and `chainmcp studio` command with loopback security, status/telemetry endpoints, and unified storage integration (M13-1).
- 984d136: Add Live Shield & OTel Observability Dashboard from SQLite WAL storage (M13-4):

  - `@chainmcp/storage`: Extended `TelemetryQueryOptions` and `TelemetryRingBuffer` (`MemoryStorageDriver` and `SqliteStorageDriver`) to support `until`, `isError`, `offset`, and `order: "asc" | "desc"` query filters.
  - `@chainmcp/admin`: Added `GET /api/v1/telemetry/metrics` and `GET /api/v1/tenants/{tenant}/telemetry/metrics` endpoints aggregating total requests, cache hit ratio, error rates, p50/p95/p99 duration percentiles, token usage, per-tool breakdown, and 12-bucket timeSeries.
  - `@chainmcp/admin`: Extended `GET /api/v1/telemetry` with status, time bounds, pagination, W3C trace correlation (`traceId`, `spanId`), and automatic secret redaction using `@chainmcp/analytics`.
  - `@chainmcp/admin`: Added Shield & OTel Observability card in Web Studio UI with live metric badges, auto-refresh polling, filter controls, event table, and detail inspection modal.
  - `@chainmcp/cli`: Added Web Studio observability integration tests.

- f0a5ae8: Add interactive projection playground with live upstream test-firing and token savings metrics to Web Studio (M13-3):

  - `@chainmcp/admin`: Added `POST /api/v1/tenants/{tenant}/contracts/{contract}/tools/{toolName}/test` endpoint for direct upstream test-firing with sandboxed execution, non-cached mode, and SSRF enforcement. Evaluates field projections (`include`/`exclude`), measures execution latency, counts raw vs. projected tokens using tokenizer, and reports token savings and percentage reduction with `admin_test_tool` audit records.
  - `@chainmcp/admin`: Added Interactive Projection Playground section in Web Studio UI with tool selector, argument JSON editor, include/exclude field filters, side-by-side Raw vs. Projected diff view, and live token savings metrics badge.
  - `@chainmcp/cli`: Added Web Studio playground integration tests.

- c8a1025: Add visual tool curation, endpoint filtering, and bidirectional configuration sync to Web Studio (M13-2):

  - `@chainmcp/declarative`: Added `enabled?: boolean` on tool descriptors, filtering out disabled tools from `DeclarativeToolSource.getTools()` while preserving descriptors in store.
  - `@chainmcp/config`: Added `tools` filter configuration (`include`, `exclude`) and `filterToolsByConfig` helper to `ContractConfigSchema` and `GatewayContractConfigSchema`.
  - `@chainmcp/admin`: Added `GET .../tools`, `GET .../tools/{toolName}`, `PATCH .../tools/{toolName}`, and `POST .../curate` endpoints with `admin_curate` audit logging and `onConfigSync` notification. Added visual Tools & Curation card in Web Studio UI.
  - `@chainmcp/cli`: Added `syncConfigToolCuration` atomic configuration sync for both `chainmcp.config.yaml` and `gateway.config.yaml` multi-contract files, and auto-restores active revisions on Studio launch.

### Patch Changes

- Updated dependencies [984d136]
- Updated dependencies [c8a1025]
  - @chainmcp/storage@0.7.0
  - @chainmcp/config@0.7.0
  - @chainmcp/declarative@0.7.0
  - @chainmcp/analytics@0.7.0
  - @chainmcp/auth@0.7.0
  - @chainmcp/core@0.7.0
  - @chainmcp/executor@0.7.0
  - @chainmcp/gateway@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies
  - @chainmcp/gateway@0.6.0
  - @chainmcp/auth@0.6.0
  - @chainmcp/core@0.6.0
  - @chainmcp/declarative@0.6.0
  - @chainmcp/executor@0.6.0
  - @chainmcp/storage@0.6.0

## 0.5.0

### Minor Changes

- Wire `@chainmcp/storage` persistence into runtime and administration packages:

  - `@chainmcp/json-navigation`: `ResultHandleRegistry` accepts optional `storageDriver` or `blobStore` (`BlobPayloadStore`). Added async persistence methods `storeAsync`, `storeIfLargeAsync`, and `resolveAsync`. Tools (`json_create_handle`, `json_inspect_shape`, `json_select_path`, `json_paginate`, `json_filter`) asynchronously resolve handles from storage and persist server-side handles across restarts. Zero breaking changes to synchronous in-memory usage.
  - `@chainmcp/admin`: Implemented `StorageDescriptorRevisionStore` extending `InMemoryDescriptorRevisionStore`. Uses `KeyValueStore` (`namespace: "chainmcp_revisions"`) to persist revision history partitioned per contract (`contract:${tenantId}:${contractName}`) with atomic index tracking (`contracts_index`).
  - `@chainmcp/config`: Added `StorageConfigSchema` (`driver: "memory" | "sqlite"`, `path?: string`, `busyTimeoutMs?: number`) and `createStorageDriverFromConfig()`. Added `storage` block to `ChainMcpConfigSchema` and `GatewayConfigSchema`. Updated `createHandleRegistryOptionsFromConfig` to forward `storageDriver`.
  - `@chainmcp/cli`: Wired `createStorageDriverFromConfig` and storage driver initialization in `serve`, `dev`, and generated server templates (`templates.ts`). Added `@chainmcp/storage` to `CHAINMCP_PACKAGE_DEPENDENCIES` for `--local-deps` generated projects.

### Patch Changes

- @chainmcp/auth@0.5.0
  - @chainmcp/core@0.5.0
  - @chainmcp/declarative@0.5.0
  - @chainmcp/executor@0.5.0
  - @chainmcp/gateway@0.5.0
  - @chainmcp/storage@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies
  - @chainmcp/gateway@0.4.1
  - @chainmcp/core@0.4.1
  - @chainmcp/auth@0.4.1
  - @chainmcp/declarative@0.4.1
  - @chainmcp/executor@0.4.1

## 0.4.0

### Patch Changes

- @chainmcp/auth@0.4.0
  - @chainmcp/core@0.4.0
  - @chainmcp/declarative@0.4.0
  - @chainmcp/executor@0.4.0
  - @chainmcp/gateway@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies
  - @chainmcp/core@0.3.1
  - @chainmcp/auth@0.3.1
  - @chainmcp/declarative@0.3.1
  - @chainmcp/executor@0.3.1
  - @chainmcp/gateway@0.3.1

## 0.3.0

### Minor Changes

- 26e83fe: Allow `DeclarativeAdmin` to take an injectable upstream `transport` and
  `resolveHost`, at the admin level and per contract binding. Descriptor-backed
  tools previously always resolved hosts with system DNS and sent requests
  through the built-in fetch transport, so callers could not stub an upstream in
  tests or route traffic through a custom agent. A binding-level `transport` or
  `resolveHost` overrides the admin-wide value for that contract; both options
  are optional and default to the previous behavior.
- 26e83fe: Add `@chainmcp/admin`, the self-hosted operator surface for declarative HTTP
  tools. Bearer tokens with explicit tenant scopes unlock validate, static
  preview, publish, active-tool, and revision-history routes under `/api/v1`,
  plus a dependency-free console. Publication lowers descriptors through a fresh
  bounded executor and hands the tools to `DynamicGateway.publishContract()`, so
  tenant ownership, revisions, activation, collision checks, and audit stay in
  the gateway. The Node transport binds loopback by default, refuses non-loopback
  binds without `allowRemote`, and validates `Host`, `Origin`, and
  `Sec-Fetch-Site` before the handler runs. Descriptor documents and revisions
  remain in memory until the persistence milestone.
- 26e83fe: Persist declarative descriptor revisions with tenant ownership, revision
  history, restart restore, and rollback. `DescriptorRevisionStore` records move
  through `candidate → active → superseded/failed`, with admin `dset_…` ids linked
  to gateway `rev_…` ids. The default in-memory store keeps prior behavior;
  `FileDescriptorRevisionStore` writes a versioned, schema-validated JSON snapshot
  with `0600` permissions, fsync, and atomic rename, and is single-writer.
  Publication writes a candidate, publishes to the gateway, then activates it, so
  a store rejection prevents publication and a gateway rejection marks the
  candidate failed. `POST .../rollback` revalidates a stored superseded revision
  and republishes it with `rollbackOf`, and `DeclarativeAdmin.restore()`
  republishes active records after a restart. Persisted descriptors contain no
  credentials and are revalidated on restore and rollback.
- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

### Patch Changes

- 5ea3ece: Add package metadata, READMEs, licenses, engines, homepage, and repository links across all workspace packages for npm distribution.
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
- Updated dependencies [998b681]
- Updated dependencies [e543870]
- Updated dependencies [8df778b]
- Updated dependencies [5ea3ece]
- Updated dependencies [8c8483c]
  - @chainmcp/declarative@0.3.0
  - @chainmcp/executor@0.3.0
  - @chainmcp/gateway@0.3.0
  - @chainmcp/core@0.3.0
  - @chainmcp/auth@0.3.0

## 0.2.0

### Minor Changes

- 26e83fe: Allow `DeclarativeAdmin` to take an injectable upstream `transport` and
  `resolveHost`, at the admin level and per contract binding. Descriptor-backed
  tools previously always resolved hosts with system DNS and sent requests
  through the built-in fetch transport, so callers could not stub an upstream in
  tests or route traffic through a custom agent. A binding-level `transport` or
  `resolveHost` overrides the admin-wide value for that contract; both options
  are optional and default to the previous behavior.
- 26e83fe: Add `@chainmcp/admin`, the self-hosted operator surface for declarative HTTP
  tools. Bearer tokens with explicit tenant scopes unlock validate, static
  preview, publish, active-tool, and revision-history routes under `/api/v1`,
  plus a dependency-free console. Publication lowers descriptors through a fresh
  bounded executor and hands the tools to `DynamicGateway.publishContract()`, so
  tenant ownership, revisions, activation, collision checks, and audit stay in
  the gateway. The Node transport binds loopback by default, refuses non-loopback
  binds without `allowRemote`, and validates `Host`, `Origin`, and
  `Sec-Fetch-Site` before the handler runs. Descriptor documents and revisions
  remain in memory until the persistence milestone.
- 26e83fe: Persist declarative descriptor revisions with tenant ownership, revision
  history, restart restore, and rollback. `DescriptorRevisionStore` records move
  through `candidate → active → superseded/failed`, with admin `dset_…` ids linked
  to gateway `rev_…` ids. The default in-memory store keeps prior behavior;
  `FileDescriptorRevisionStore` writes a versioned, schema-validated JSON snapshot
  with `0600` permissions, fsync, and atomic rename, and is single-writer.
  Publication writes a candidate, publishes to the gateway, then activates it, so
  a store rejection prevents publication and a gateway rejection marks the
  candidate failed. `POST .../rollback` revalidates a stored superseded revision
  and republishes it with `rollbackOf`, and `DeclarativeAdmin.restore()`
  republishes active records after a restart. Persisted descriptors contain no
  credentials and are revalidated on restore and rollback.
- 180f2f0: Documentation truth pass (P0-8).

  - README now says the project is pre-1.0 and that the 1.0 release is deliberately withheld; registry `npx @chainmcp/cli` and bare `chainmcp` examples are marked as requiring publishing or an installed CLI (clone path is `node packages/cli/dist/bin.js`); intended technology no longer lists Hono or PostgreSQL (no database metadata store ships); token accounting, JSON navigation, response-schema enforcement, and auth-policy language match the shipped behavior.
  - `docs/getting-started.md`: response schemas are enforced by the executor when `server.validateResponses` is `warn`/`enforce`; authentication policies are not enforced by the compiler. Code-first init examples now include `--local-deps`.
  - `docs/deployment.md`: generated-server install and Dockerfile steps now use pnpm in local-deps mode.
  - `docs/product-guide.md`: softened `reduce payloads by up to 90%`, `sub-millisecond`, and `military-grade` marketing claims; corrected metric names to the four emitted by `OpenTelemetryMetricsSink` (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`, `chainmcp.tool.payload_bytes`); clarified JSON navigation requires the full document supplied inline.
  - Added a CI drift guard: `pnpm docs:check` validates that every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and that the README `## Core capabilities` bullets are all covered. Wired into `pnpm check` and CI.

### Patch Changes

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
- Updated dependencies [998b681]
- Updated dependencies [e543870]
- Updated dependencies [8df778b]
- Updated dependencies [8c8483c]
  - @chainmcp/declarative@0.2.0
  - @chainmcp/executor@0.2.0
  - @chainmcp/gateway@0.2.0
  - @chainmcp/core@0.2.0
  - @chainmcp/auth@0.2.0
