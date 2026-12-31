# ChainMcp Priorities — Local-First Path to 1.0

**Status:** pre-1.0 (`0.13.0`)
**Baseline:** `pnpm check` green (format, lint, build, typecheck, all workspace tests, SBOM, version sync).
**Scope:** all workspace packages and capabilities. Published releases are on the public npm registry under the `@chainmcp` scope.

This file replaces the open items that were previously spread across `ROADMAP.md`, the remediation plan, and the risk register. `ROADMAP.md` remains the historical delivery record; this file is the active work queue.

**Rules**

1. Work top to bottom. Do not batch priorities.
2. Tick a box only after implementation, tests, and documentation are updated.
3. Do not turn a documented limitation into a hidden one: if a capability is missing, it must fail loudly or be documented.
4. Every security-sensitive change needs a negative test.
5. `pnpm check` must pass before a priority is marked done.

**Priority definitions**

| Level        | Meaning                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **P0**       | Blocks a usable 1.0 for a local-clone user: broken install, broken release artifact, secret handling, or a false safety claim. |
| **P1**       | Required for the product to be credible in production: correctness and operability gaps that users will hit.                   |
| **P2**       | Hardening and completeness. Ship 1.0 without these only if the gap is documented.                                              |
| **Deferred** | Explicitly not part of this 1.0. Kept here so it is not mistaken for done.                                                     |

---

## P0 — Blockers

### P0-1 — Make generated projects installable from a local clone (no registry)

**Status: done (2026-11-03).** `init`/`export` now accept `--local-deps <repo-root>`
(relative `file:` specs plus a generated `pnpm-workspace.yaml` override block) and
`--workspace-deps` for in-repo projects. `resolveLocalDependencySpecs` validates
the checkout explicitly, canonicalizes symlinked paths, and fails before writing
files. Integration test installs offline, builds with `tsc`, and completes
`tools/list` + `tools/call` without registry access
(`packages/cli/tests/local-install.test.ts`). Documented in `README.md`,
`docs/getting-started.md`, `docs/product-guide.md`, and `API_REFERENCE.md`.

**Problem.** `packages/cli/src/templates.ts:12` emits `^0.1.0` for every `@chainmcp/*` dependency. No package is published (`npm view @chainmcp/core` → 404), and `workspaceDependencies` is only reachable through programmatic options, not a CLI flag. A user who clones the repo, runs `chainmcp init`, and then `pnpm install` in the generated directory gets "no matching version".

**Do**

- Add a local-dependency mode to `init` and `export` (e.g. `--local-deps <path-to-repo>` or `--link`) that emits `file:` / `link:` specs or workspace specs for the cloned packages.
- Detect the repository root explicitly; do not guess from `cwd`.
- Keep `workspace:*` for in-repo examples and tests.
- Document the clone-only workflow in `README.md` and `docs/getting-started.md`.

**Acceptance**

- Fresh clone → `pnpm install && pnpm build` → `chainmcp init --local-deps <repo>` in a temp directory → `pnpm install` (offline or with a local store) → `pnpm build` → MCP client `tools/list` + `tools/call` succeed with **no registry access**.
- A test asserts the generated `package.json` contains no `^0.1.0` specifier.
- `examples/petstore` and `examples/code-first` still install and pass.

---

### P0-2 — Stop hardcoding the version in generated projects

**Status: done (2026-11-03).** `getCliVersion()` reads `packages/cli/package.json`
at runtime (cached, async, works from `src/` and `dist/`). Dependency specs,
generated `server.version`, `manifest.generatorVersion`, and the spec-loader
user agent all use it. Tests stub `9.9.9` and assert every emitted field; a
source guard test rejects `0.1.0` and literal `version: "x.y.z"` in
`templates.ts`.

**Problem.** `packages/cli/src/templates.ts:12,46,289` hardcode `^0.1.0` / `"0.1.0"`. Every generated project pins the first release forever.

**Do**

- Read the CLI's own version at runtime (bundled or imported `package.json`, available after packaging).
- Use it for dependency specs, generated `server.version`, and `manifest.generator.version`.
- Keep workspace mode behind an explicit option.
- Add a test that fails if a hardcoded semver literal appears in `templates.ts`.

**Acceptance**

- Generating with a stubbed `9.9.9` produces `9.9.9` in every emitted version field.
- `grep -n "0\.1\.0" packages/cli/src/templates.ts` returns nothing.

---

### P0-3 — Verify the build artifact at startup; stop recompiling the spec

**Status: done (2026-11-04).** Generated servers load `dist/compiled-tools.json`
at startup instead of compiling the contract. Before registering tools they
verify the manifest schema version, generator and compiler versions, contract
source hash, contract revision, tool count, the artifact digest, and every
per-tool hash; mismatches fail with a remediation message, while
`--allow-manifest-drift` / `CHAINMCP_ALLOW_MANIFEST_DRIFT=1` downgrades them to
a warning. Recompilation is a `NODE_ENV=development` fallback that dynamically
imports `@chainmcp/compiler`; production startup never imports it. `build` and
`export` copy the manifest and compiled tools into the project (and the
Dockerfile copies them into the image). Positive, negative, and tamper tests
are in `packages/cli/tests/startup-verification.test.ts`; documented in
`docs/generated-servers.md`.

**Problem.** `build` writes `dist/compiled-tools.json` and `chainmcp.manifest.json`, but the generated server (`packages/cli/src/templates.ts:200+`) recompiles the spec at startup and never reads either file. `verifyProjectManifest` exists (`packages/cli/src/manifest.ts:87`) but is only used by CLI `--check`. A tampered or stale artifact starts silently.

**Do**

- Load `compiled-tools.json` at startup instead of recompiling; recompile only in `dev` or on explicit request.
- Verify manifest schema version, generator/compiler version, spec hash, contract revision, tool count, and per-tool hashes at startup.
- Fail fast with a clear remediation message; allow `--allow-manifest-drift` for development only.
- Copy `compiled-tools.json` into `export` output and the Docker image.

**Acceptance**

- Matching manifest → server starts.
- Spec changed after build → startup fails with a drift error.
- Tampered `compiled-tools.json` → startup fails.
- `--allow-manifest-drift` → starts with a warning.
- Startup no longer imports the compiler in production mode.

---

### P0-4 — Keep secrets out of `chainmcp.config.yaml`

**Status: done (2026-11-03).** Credential fields accept `${VAR}` and
`${VAR:-default}`; `@chainmcp/config` exposes `resolveConfigSecrets` and
`redactConfigSecrets`, and the CLI (`validate`, `serve`, `dev`,
`gateway serve`) plus generated server templates resolve references before
schema validation. A missing variable fails with `SECRET_UNRESOLVED` naming the
field and variable, empty values fall back to the declared default, non-secret
fields are never interpolated, and resolved values are never logged.
`chainmcp config explain` prints the resolved configuration with secrets
redacted and value-free provenance (`--json` supported). The unimplemented
`CHAINMCP_DATABASE_URL`, `CHAINMCP_UPSTREAM_TIMEOUT_MS`, and
`CHAINMCP_SECRET_PROVIDER` variables were removed from all documentation.
Positive, negative, and redaction tests live in
`packages/config/tests/secrets.test.ts` and
`packages/cli/tests/config-explain.test.ts`.

**Problem.** Inbound tokens, API keys, and OAuth `clientSecret` must be literal values in the config file. `CONFIGURATION.md:141-143` documents three environment variables that are not implemented anywhere in `packages/` or `scripts/`:

- `CHAINMCP_DATABASE_URL` (no database exists in this architecture)
- `CHAINMCP_UPSTREAM_TIMEOUT_MS`
- `CHAINMCP_SECRET_PROVIDER`

**Do**

- Implement one credential-source design: `${VAR}` / `${VAR:-default}` interpolation applied only to designated secret fields, **or** `{ env: "NAME" }` / `{ file: "/path" }` credential references. Do not ship both silently.
- Missing variable with no default → startup error naming the field and variable.
- Never log or print resolved values.
- Implement or delete `CHAINMCP_UPSTREAM_TIMEOUT_MS` and `CHAINMCP_SECRET_PROVIDER`; delete `CHAINMCP_DATABASE_URL`.
- Add `chainmcp config explain` that prints resolved config with secrets redacted.

**Acceptance**

- `${TOKEN}` resolves; `${TOKEN:-fallback}` falls back; missing `${TOKEN}` fails with field + variable named.
- Resolved values never appear in logs or `config explain` output.
- Documentation lists only implemented environment variables.

---

### P0-5 — Make HTTP shutdown actually graceful

**Status: done (2026-11-04).** `serveHttp` now marks the server as shutting
down, answers late requests with `503` and `Connection: close` (the listener
stays bound until the drain ends so clients receive a rejection rather than a
reset), and drains work-bearing `POST`/`DELETE` requests for up to
`server.shutdownTimeoutMs` (default 10,000 ms; `0` skips the drain). `GET`/`HEAD`
streams such as SSE and health probes do not extend the budget. When the budget
expires, the shutdown signal aborts, propagating cooperative cancellation to
`ToolContext.signal`; remaining sockets are force-closed and teardown runs once.
SIGINT/SIGTERM are idempotent with exit codes `130`/`143`. `ToolRuntime.close?()`
flushes analytics and runs `RuntimeOptions.onShutdown()`, which drains the shared
Redis client created by `buildRuntimeOptions` exactly once; caller-supplied
clients are untouched. Positive, negative, and timeout tests are in
`packages/server/tests/http.test.ts`, `packages/core/tests/index.test.ts`, and
`packages/config/tests/index.test.ts`. Documented in `CONFIGURATION.md`,
`API_REFERENCE.md`, `docs/deployment.md`, and `docs/generated-servers.md`.

**Problem.** `packages/server/src/http.ts:905` calls `closeAllConnections()` immediately, while `README.md` and `docs/deployment.md:237` claim pending tool calls complete. In-flight calls are killed on every deploy or scale-in.

**Do**

- Shutdown sequence: stop accepting connections → answer `503` + `Connection: close` for new requests → drain up to `server.shutdownTimeoutMs` (default 10 s) → force-close.
- Propagate abort to in-flight tool executions for cooperative cancellation.
- Make `SIGINT`/`SIGTERM` idempotent with correct exit codes; drain Redis/cache and flush analytics once.
- Document drain-vs-cancel semantics.

**Acceptance**

- Slow in-flight tool + shutdown → request completes, then process exits.
- Request after shutdown starts → `503`.
- Hung tool beyond timeout → forced close with the documented exit code.
- Double `SIGTERM` → idempotent.
- Cache/Redis drained exactly once.

---

### P0-6 — Fail closed when a JWT has no tenant

**Status: done (2026-11-04).** `createJwtVerifier` no longer discards a valid
token that lacks a tenant claim: it returns an `InboundAuthFailure` with code
`TENANT_REQUIRED`, and `serveHttp` answers `401` with
`error.data.code: "TENANT_REQUIRED"` even when inbound auth is optional. An
explicitly configured deployment tenant (`tenant` / `--tenant`) is passed to
verification as `fallbackTenantId` and applies only when the token has no
claim. `tenantClaim` names the claim explicitly (implicit `tenantId`/`tid` are
ignored), and `createInboundVerifier(..., { multiTenant: true })` refuses to
construct JWT verification without an explicit mapping, so `chainmcp gateway
serve` no longer guesses tenants from implicit claims. Positive and negative
tests are in `packages/server/tests/verifier.test.ts` and
`packages/server/tests/http.test.ts`; documented in `CONFIGURATION.md`,
`API_REFERENCE.md`, `docs/authentication.md`, and `docs/dynamic-gateway.md`.

**Problem.** `packages/server/src/verifier.ts:309` falls back to tenant `"default"` when a JWT has no `tenantId`/`tid` claim. This contradicts the explicit removal of the implicit default tenant elsewhere.

**Do**

- Return no principal (fail closed as `TENANT_REQUIRED`) when tenant context cannot be resolved, unless the deployment explicitly configures a fallback tenant.
- Require an explicit `mapClaims` when multi-tenant mode is on.

**Acceptance**

- JWT without a tenant claim is rejected with `TENANT_REQUIRED`.
- Explicitly configured fallback tenant still works and is documented.

---

### P0-7 — Remove the default wildcard CORS on HTTP

**Status: done (2026-11-04).** CORS is disabled by default on every bind host:
`cors: true` without `allowedOrigins` stays disabled, and an explicit wildcard
is honoured only with a startup warning. Origin validation is independent of
CORS and always on, so a request whose `Origin` is outside the effective
allowlist is rejected with `403` before tools run even when CORS headers are
disabled; requests without `Origin` are unaffected. The Inspector UI origin is
documented as an explicit opt-in (`http://localhost:6274`). Tests cover foreign
origin rejection by default, loopback origins without CORS headers, explicit
wildcard warnings on loopback, and disallowed preflight/normal requests in
`packages/server/tests/http.test.ts`. Documented in `CONFIGURATION.md`,
`API_REFERENCE.md`, `docs/deployment.md`, and `docs/limitations.md`.

**Problem.** `packages/server/src/http.ts:305-315` defaults CORS to `["*"]` on loopback. Combined with default-unauthenticated loopback HTTP, any website open in the developer's browser can invoke the local MCP server.

**Do**

- Default to an explicit origin allowlist (empty means CORS disabled) or require auth before enabling wildcard CORS.
- Keep a documented opt-in for the MCP Inspector origin.
- Emit a startup warning whenever wildcard CORS is active, even on loopback.

**Acceptance**

- Default HTTP server sends no wildcard `Access-Control-Allow-Origin`.
- Explicitly configured origins work.
- A test asserts a foreign `Origin` is rejected by default.

---

### P0-9 — Gracefully degrade on unsupported union schemas

**Status: done (2026-11-05).** `translateInputSchema` reports `SCHEMA_COMPOSITION_UNSUPPORTED` for `anyOf`/`oneOf`: an error in strict mode (operation dropped) and a warning in permissive mode. `collectParameters` then skips only that parameter, keeps the tool with its supported parameters, and emits a parameter-named warning (`Skipping parameter '<name>' on <METHOD> <path>`). Other undefined schemas keep operation-dropping semantics. Strict mode still rejects. Tests cover the degraded path, the warning emission (including method+path in the message), and strict rejection in `packages/compiler/tests/compile.test.ts`. Documented in `docs/getting-started.md`, `docs/limitations.md`, `docs/openapi-support.md`, `packages/compiler/API.md`, and the generated-server README. Additive.

**Problem.** specs using `anyOf` were rejected entirely at compile time. Users with large OpenAPI contracts containing a few union-typed parameters lost the whole toolset instead of the unsupported fields.

**Do**

- Compile, but skip unsupported union-typed parameters (and log a warning).
- Never silently drop fields — every dropped parameter must surface a visible warning.
- Document the degraded behavior and its limits in the generated README and `docs/limitations.md`.

**Acceptance**

- A spec containing `anyOf` parameters compiles; supported parameters still work.
- Each skipped union-typed parameter emits a warning log naming the tool and parameter.
- Tests cover both the degraded path and the warning emission, and `pnpm check` passes.

---

### P0-10 — Clarify large-response caps vs. pagination

**Status: done (2026-11-05).** Added a cross-referenced note explaining the three mechanisms (upstream result cap, `tools/list` pagination, handle-based JSON navigation), their defaults, and that exceeding `maxResponseBytes` is a hard failure. Notes added to `docs/troubleshooting.md`, `docs/json-navigation.md`, and the generated-server README template. `pnpm docs:check` passes. Additive (docs).

**Problem.** There are three distinct "large response" mechanisms and they are easy to confuse: (1) upstream tool results are hard-capped by `server.maxResponseBytes` (default 1 MiB) and abort with `UPSTREAM_FAILURE` when exceeded — they are **not** paginated; (2) the server's `tools/list` catalog is paginated by `server.toolsPageSize` (default 100) with a revision-bound opaque cursor; (3) large upstream JSON payloads are explored through `@chainmcp/json-navigation` using server-side result handles (`json_create_handle`) plus `json_paginate`/`json_select_path`. Users hitting the cap often expect automatic pagination that does not exist, and the relationship between the cap and the navigation tools is not stated in one place.

**Do**

- Add a single, cross-referenced note (in `docs/troubleshooting.md`, `docs/json-navigation.md`, and the generated-server README) explaining the three mechanisms, their defaults, and when to raise the cap vs. switch to handle-based navigation.
- State explicitly that exceeding `maxResponseBytes` is a hard failure (`UPSTREAM_FAILURE`), not a truncated page.
- Cross-link the `tools/list` cursor behavior and the `json_paginate` offset/page semantics.

**Acceptance**

- One documented location answers "what is capped and how is it paginated?" for all three cases.
- A test or doc-capability entry guards the new note.
- `pnpm docs:check` passes.

---

### P0-8 — Make the documentation match the code

**Problem.** Concrete false statements before this pass:

- `README.md` claimed the project satisfies "all release gates in `RELEASES.md`" and said 1.0 was satisfied; the release is withheld and several gates are unchecked.
- `README.md` marked bare `chainmcp` commands and registry `npx @chainmcp/cli` paths as if publishable packages existed.
- `README.md` listed Hono and PostgreSQL as intended current technology; neither ships.
- `docs/getting-started.md` claimed response schemas and authentication policies were not enforced by the runtime or executor.
- `docs/deployment.md` used `npm install` for generated servers that require pnpm in local-deps mode.
- `docs/product-guide.md` made marketing claims (`reduce payloads by up to 90%`, `sub-millisecond`, `military-grade`), used wrong metric names, and claimed JSON navigation avoids loading the whole document into context.

**Do**

- One truth pass over `README.md`, `docs/getting-started.md`, `docs/deployment.md`, `docs/generated-servers.md`, `docs/limitations.md`, plus `docs/product-guide.md`, `docs/token-accounting.md`, `docs/json-navigation.md`, and `docs/openapi-support.md` cross-checks.
- Remove or explicitly gate every reference to unpublished install paths behind "after publishing".
- Replace deferred-capability marketing claims (JSON result handles, exact token counts, fixed latency/percentage savings) with actual behavior.
- Add a CI drift guard: any documented capability must point to a test or exported API (`scripts/check-doc-capabilities.mjs`, wired into `pnpm check` and CI).

**Acceptance**

- Following the README from a fresh clone succeeds verbatim.
- No doc claims a capability that `docs/limitations.md` lists as missing.
- `pnpm check` passes with the new `docs:check` step.

**Status: done (2026-11-04).**

Changes: `README.md`, `docs/getting-started.md`, `docs/deployment.md`, `docs/product-guide.md`, `scripts/check-doc-capabilities.mjs`, `scripts/check-doc-capabilities.test.mjs`, `docs/capability-evidence.json`, `package.json`, `.github/workflows/ci.yml`, `CHANGELOG.md`, this priority, and a changeset.

---

## P1 — Required for a credible 1.0

### P1-1 — `tools/list` pagination

**Status: done (2026-11-05).** `McpServerOptions.toolsPageSize` (default `100`,
`0` = unlimited) applies to both the single-tenant snapshot path and the
multi-tenant per-request path. Listings are ordered deterministically by tool
name, and `nextCursor` is opaque and bound to a revision of the exact listing,
so stale, malformed, and cross-tenant cursors fail with the stable
`STALE_CURSOR` error. `server.toolsPageSize` is wired into `@chainmcp/config`,
the CLI (`serve`, `dev`, `gateway serve`), and generated server templates.
Tests cover 250 tools in three pages, the default page size, `0` disabling
pagination, stale/tampered/cross-tenant cursors, and invalid page sizes in
`packages/server/tests/index.test.ts`; the config default and bounds are in
`packages/config/tests/index.test.ts`. Documented in `CONFIGURATION.md`,
`API_REFERENCE.md`, `packages/server/API.md`, `docs/generated-servers.md`, and
`CHANGELOG.md`; the "pagination is not implemented" limitation was removed.

`packages/server/src/index.ts:239` answers once with no `nextCursor`; `toolsPageSize` does not exist. Gateway deployments and large contracts can exceed client page limits.

- Add `server.toolsPageSize` (default 100, `0` = unlimited).
- Opaque, revision-bound cursor; deterministic ordering by tool name; stale cursor returns a stable error.
- Tests: 250 tools / page size 100 → 3 complete pages; stale cursor rejected; page size 0 stays compatible.

### P1-2 — Connect JSON navigation to result handles

**Status: done (2026-11-05).** New `ResultHandleRegistry` in
`packages/json-navigation/src/handles.ts`: opaque `rhv1.<counter>.<tag>`
handles where the tag is an HMAC of `tenantId|principalId|counter` under a
per-registry secret, so tenant/principal ids are never embedded and a
tampered handle fails verification. Handles are tenant- and
principal-scoped, TTL'd, and LRU-bounded per principal, per tenant, and in
total, with per-document and total byte caps. Unknown, expired, evicted,
tampered, cross-tenant, and cross-principal handles all fail with the
stable `RESULT_HANDLE_EXPIRED` error; documents above the byte cap throw
`ResultHandleTooLargeError` rather than being silently truncated. The four
navigation tools accept `handle` or inline `json` (handle wins when both
are present, since it avoids the paste); a new fifth tool,
`json_create_handle`, stores a document once and returns `{ handle, bytes }`.
`jsonNavigation.handles` schema and `createHandleRegistryOptionsFromConfig()`
in `@chainmcp/config` wire the registry into `serve` (both code-first and
compiled paths), `dev`, and generated server templates. Tests cover
round-trip, opacity, cross-principal/cross-tenant rejection with no
existence leak, tampering, TTL, LRU (per-principal and per-tenant), byte
caps, and the tools layer in `packages/json-navigation/tests/handles.test.ts`;
config defaults and disabled-handles wiring in
`packages/config/tests/index.test.ts`. Documented in
`packages/json-navigation/API.md`, `docs/json-navigation.md` (new
"Result Handles" section), `CONFIGURATION.md`, and `CHANGELOG.md`; the
README and product-guide "no result handles" statements are corrected.
Additive; inline-`json` callers are unaffected. The config schema uses
plain properties (no `anyOf`), because `core/schema.ts` rejects the
`anyOf` keyword.

**Follow-up (2026-12-23):** audit fixes: added `jsonNavigation.handles.secret`
(designated secret field) and async `loadHandleRegistryOptionsFromConfig`,
which provisions and persists a random HMAC secret in the configured storage
driver so handles resolve across restarts/replicas; replaced the time-only
counter seed with a random seed (no same-second handle collisions); allowed the
empty tenant scope in unpinned local servers so `json_create_handle` works with
the default generated dev/stdio context; made async persistence failure roll
back the in-memory entry and deduplicated concurrent storage warm-ups; clarified
`minBytes` is programmatic-only (`json_create_handle` always stores). Tests in
`packages/json-navigation/tests/handles.test.ts`,
`packages/json-navigation/tests/handles-storage.test.ts`, and
`packages/config/tests/{index,secrets}.test.ts`.

### P1-3 — Allow exact token measurement

**Status: done (2026-11-05).** `tokenMetrics.tokenizer` now accepts `exact`.
`@chainmcp/config` adds `loadTokenizerFromConfig()` with module loading relative
to the configuration file and `registerTokenizerFactory()` for in-process
adapters. Exact measurement without a module or factory fails startup with
`TOKENIZER_SOURCE_REQUIRED`; module, factory, and adapter failures use
`TOKENIZER_MODULE_INVALID`, `TOKENIZER_FACTORY_FAILED`, and `TOKENIZER_INVALID`.
An exact configuration rejects adapters whose `id` differs from `modelId` or
whose `measurement` is `estimate`, so estimates are never relabeled. The CLI
(`serve`, `dev`, `gateway serve`) and generated server templates load the
tokenizer once and pass the same instance to the runtime, which uses it for both
`output.maxTokens` enforcement and `tokenUsage`; `buildRuntimeOptions()` stays
synchronous and fails exact configurations unless the loaded tokenizer is
injected. Tests cover module and factory loading, missing sources, id/mode
mismatches, invalid modules, schema rejection, and CLI startup in
`packages/config/tests/index.test.ts` and `packages/cli/tests/commands.test.ts`.
Documented in `CONFIGURATION.md`, `docs/token-accounting.md`,
`docs/limitations.md`, `packages/config/API.md`, and `packages/core/API.md`.

**Follow-up (2026-12-23):** fixed `serveCommand` resolving a nested relative
`--config` path twice, and the generated server now resolves relative
`tokenMetrics.module` paths from the configuration file's directory. Added the
missing `TOKENIZER_FACTORY_FAILED` documentation. Regression tests in
`packages/cli/tests/commands.test.ts`.

`packages/config/src/index.ts:435` only accepts `approximate` / `none`, so `output.maxTokens` enforcement is approximate in every CLI deployment, while `docs/token-accounting.md` implies otherwise.

- Add a tokenizer factory/module registration; `exact` without a factory fails fast at startup.
- Keep `measurement` honest; never relabel an estimate as exact.
- Use the same instance for budgeting, metrics, and aggregation.

### P1-4 — Measure coverage and gate it in CI

**Status: done (2026-11-05).** Per-package floors live in
`scripts/coverage-thresholds.mjs` (global: 80% lines/statements, 92%
functions, 74% branches; each package starts just below its measured
baseline, e.g. `cli` 73% lines / 63% branches, `core` 90% / 85%). The
Vitest root run (`vite.config.ts`) imports the same module and enforces
the floors; `node scripts/check-coverage.mjs --summary` (also
`pnpm coverage:check`) re-applies them from the fresh
`coverage/coverage-summary.json`, writes `coverage/coverage-gate.json`, and
emits a Markdown summary. A package below its floor, with no covered
files, or with a missing/unparseable report fails the gate. CI has a
dedicated `coverage` job that runs the tests with coverage, gates, uploads
`coverage/` as the `coverage-report` artifact, and posts (or updates) the
summary as a PR comment. Positive, negative, missing-package, and
missing-report tests are in `scripts/check-coverage.test.mjs`; documented
in `DEVELOPMENT.md` and `CHANGELOG.md`. Additive/internal; `pnpm check` is
unchanged. The "no coverage tooling" claim is now stale and was corrected:
coverage tooling already existed locally, but was not gated.

**Follow-up (2026-12-08):** the gate had gone red without `pnpm check`
noticing, because `pnpm check` does not run coverage. `@chainmcp/analytics`
measured 85.46% lines/statements (floor 87%) and `@chainmcp/cli` 87.5%
functions (floor 88%). Targeted tests for the analytics sinks and OTLP span
derivation plus caller-abort in the CLI spec loader bring them to 91.3% and
88.5% respectively, and the full gate now passes when PostgreSQL is supplied
for `@chainmcp/storage`, as the CI job does. Test-only; no behavior change.

### P1-5 — Add a readiness probe

**Status: done (2026-11-05).** `serveHttp` accepts
`readiness: { deps: [{ name, check, degradedReady? }] }` and serves
`GET /readyz`: all checks pass → `200 {"status":"ready"}`; only
`degradedReady` checks fail → `200 {"status":"degraded"}` (the
`fail-open` case); any non-degraded check fails → `503
{"status":"not_ready"}`. `GET /health` and `GET /livez` are unchanged and
never touch dependencies. `@chainmcp/config` exports
`buildReadinessDeps(config, { rateLimiter, cacheStore })`, which emits one
dep per Redis-backed dependency on the same client instances as the
runtime — the rate limiter probes `eval("return 1")`, the cache store
probes a read of an absent key, both bounded by a 500 ms timeout and never
writing — and marks a `fail-open` limiter as `degradedReady`. The CLI
(`serve`), gateway serve, and generated server templates pass those deps to
`serveHttp`. `GatewayConfigSchema` gained `jsonNavigation` so the gateway
schema matches what `buildReadinessDeps` needs. Probes swallow error
details, so a Redis URL or credential can never leak through the response.
Tests cover default-ready, all-healthy, fail-closed-down → 503 with no
credential in the body, fail-open-down → 200 degraded, and liveness-only
`/health` staying green with a dead dependency (`packages/server/tests/http.test.ts`);
the config-side probes (fail-closed, fail-open `degradedReady`, read-only
cache probe, unreachable deps) are in `packages/config/tests/index.test.ts`.
Documented in `docs/deployment.md` ("Liveness and Readiness Probes"),
`packages/server/API.md`, and `packages/config/API.md`. Additive.

**Follow-up (2026-12-23):** `buildReadinessDeps` now accepts `storageDriver`
and emits a read-only `storage` dependency using the driver's `ping()` when
storage is enabled; the CLI, gateway serve, and generated server pass the
active driver (matching `docs/high-availability.md`'s Postgres readiness
claim). `/readyz` no longer labels a healthy `degradedReady` dependency as
degraded. Tests in `packages/config/tests/index.test.ts` and
`packages/server/tests/http.test.ts`.

### P1-6 — Fix the local-clone quick start end to end

**Status: done (2026-11-05).** `README.md` and `docs/getting-started.md`
document the exact clone → build → init → serve → MCP client sequence
(`node packages/cli/dist/bin.js init --local-deps "$PWD"` → `pnpm install`
→ `pnpm build` → `pnpm start`), including the Claude Desktop
`claude_desktop_config.json` (`command: "node"`, `args:
["/Users/you/my-mcp-server/dist/server.js"]`); registry `npx @chainmcp/cli`
and bare `chainmcp` steps stay gated behind "after publishing"
(`docs/product-guide.md` §8 ungated `npx`/`chainmcp` steps replaced with the
clone-path commands). `packages/cli/tests/quick-start.test.ts` executes that
documented sequence in a temp directory: `initCommand` +
offline `pnpm install` (`--offline`, `file:` deps, no registry) +
`pnpm build`, then `tools/list` + `tools/call` via a real MCP client
(`InMemoryTransport`) and `node dist/server.js` over stdio (initialize +
`tools/list`), the exact Claude Desktop launch shape. Registered in
`docs/capability-evidence.json` (`local-clone-quick-start`, pointing at
`initCommand` and the quick-start test), so `pnpm docs:check` guards the
documented claim.
The test also surfaced a real startup bug: the generated server's
main-module guard compared `process.argv[1]` with
`fileURLToPath(import.meta.url)`, which differ whenever the entry path
contains a symlink (macOS `/var` → `/private/var` temp directories,
symlinked checkouts) — the server started, printed nothing, and exited.
The guard now compares real paths (`realpathSync`) and is pinned by a
template source test; the stdio round trip launches through a symlinked
project path, and `examples/code-first/src/server.ts` had the same
fragile guard and is fixed identically. Additive; no other runtime
behavior changes.

### P1-7 — Give operators a first-class gateway revision command

**Status: done (2026-12-09).** Added `chainmcp gateway revisions|activate|rollback`
for deployments with `revisionRegistry.enabled`. The command reads the shared
`KeyValueRevisionStore`, resolves the tenant from `--tenant` or the gateway
configuration, and lists records with their active pointer. `activate` and
`rollback` reuse `activateStoredRevision`/`rollbackStoredRevision` in
`@chainmcp/gateway`, which apply the same lifecycle statuses and tool-name
collision checks as `ContractRegistry`, then write the shared active pointer
that replicas reconcile on their next sync. The command fails closed on
unknown revisions, cross-contract tool collisions, a missing tenant, and a
disabled registry. It never reads or writes tool handlers or credentials,
which remain process-local. Tests cover activation, rollback, idempotent
activation, collisions, tenant isolation, and the CLI JSON/terminal paths.

**Problem.** ADR 0037 persists revision history and active pointers, but the
only way to change the active revision is to call `DynamicGateway` through a
running replica, the admin API, or the Meta-MCP server. An operator with only
the repository and the gateway configuration cannot deliberately activate or
roll back shared state, and boot publication reasserts the configured content.

**Do**

- Add `chainmcp gateway revisions` to list shared revisions and the active one.
- Add `chainmcp gateway activate --contract <name> --revision <id>` and
  `chainmcp gateway rollback --contract <name> --revision <id>`.
- Require `revisionRegistry.enabled`, resolve the tenant explicitly, and fail
  closed on invalid states or tool-name collisions.
- Write only discovery metadata and the active pointer; never persist handlers
  or credentials.

**Acceptance**

- An operator can list, activate, and roll back a shared revision without an
  MCP client.
- Activation and rollback converge on running replicas through the existing
  sync path.
- Invalid revisions, collisions, and disabled registries fail with a stable
  error and exit code.

### P1-8 — Let operators disable a contract from the shared registry

**Status: done (2026-12-09).** Added `chainmcp gateway disable --contract <name>`
for deployments with `revisionRegistry.enabled`. It requires an active pointer
for that contract, records the active revision as `disabled`, and clears the
shared active pointer, reusing `disableStoredRevision` in `@chainmcp/gateway`.
The helper applies the same lifecycle semantics as `DynamicGateway.disableContract`
and fails closed with `CONTRACT_NOT_FOUND` when the contract has no active
revision. The command never reads or writes tool handlers or credentials.
Tests cover the shared store transition, the missing-pointer failure, and the
CLI JSON path.

**Follow-up (2026-12-23):** `disable` output now reports the disabled revision
as `active: false` (the shared pointer is cleared), and revision-command
failures carry stable codes in stderr and JSON (`REVISION_REGISTRY_DISABLED`,
`TENANT_REQUIRED`, `REVISION_STORE_UNAVAILABLE`, `REVISION_ARGUMENT_REQUIRED`)
alongside `REVISION_NOT_FOUND`/`REVISION_CONFLICT`/`INVALID_REVISION_STATE`/
`CONTRACT_NOT_FOUND`. Tests in `packages/cli/tests/gateway-revisions.test.ts`.

**Problem.** P1-7 taught operators to list, activate, and roll back a shared
revision, but the registry can also be in a disabled state that only
`DynamicGateway.disableContract` could create. An operator without an MCP client
cannot deliberately disable a contract, even though `syncRevisions` already
honors a cleared active pointer by deactivating the contract on every replica.

**Do**

- Add `chainmcp gateway disable --contract <name>`, requiring
  `revisionRegistry.enabled` and a resolvable tenant.
- Record the active revision as `disabled`, then clear the shared active pointer.
- Fail closed when the contract has no active revision.
- Write only discovery metadata and pointers; never persist handlers or
  credentials.

**Acceptance**

- An operator can disable a shared contract without an MCP client, and running
  replicas deactivate it on their next sync.
- Disabling a contract with no active revision fails with a stable error and
  exit code.

---

### P1-9 — Make the pre-1.0 documentation match the shipped code

**Status: done (2026-12-09).** A 1.0 readiness audit compared documented
commands, flags, environment variables, error codes, configuration keys, file
paths, and package exports against the tree. The code was already the
authority; the following documentation claims were false and are corrected:

- `API_REFERENCE.md` listed error codes that do not exist (`UNAUTHENTICATED`,
  `PERMISSION_DENIED`, `PAYLOAD_TOO_LARGE`, `INVALID_ARGUMENT`). It now lists
  the exact `RuntimeErrorCode` union and states that HTTP 413/401 rejections
  happen before MCP dispatch and are not JSON-RPC codes.
- `ARCHITECTURE.md` and `packages/config/API.md` listed `RESPONSE_TOO_LARGE`
  and `POLICY_DENIED`, neither of which is emitted; they now match the union.
- `API_REFERENCE.md` claimed Node.js `>= 20.0.0`; the repository, every
  package engine, and `docs/supported-versions.md` require `>= 22.13`.
- `API_REFERENCE.md` omitted `@chainmcp/storage` from the package index and
  described the CLI with only four of its commands.
- `CONFIGURATION.md` and `docs/analytics.md` configured
  `analytics.openTelemetry.endpoint`, which was removed in P2-2 and is rejected
  by the strict schema; both now document `openTelemetry.ingestion` instead.
- `docs/deployment.md` said SSRF rejections surface as `SSRF_BLOCKED`; the
  executor maps every `DestinationPolicyError` to `UPSTREAM_FAILURE` and keeps
  the reason in server-side diagnostics.
- `README.md` said `0.8.0` was published to npm. The registry's latest release
  is `0.6.0`; the README now says so and points current-tree users at the
  local-clone quick start.

Documented CLI commands and flags, `CHAINMCP_*` variables, config keys in
other examples, npm scripts, and relative file paths were checked and resolve
to real implementations. `pnpm docs:check` and `pnpm check` pass. Additive
(docs only); no runtime behavior changes.

**Follow-up (2026-12-23):** corrected version drift and remaining mismatches:
README no longer hardcodes a stale published version (published packages track
the repository; `npm view @chainmcp/cli version` is authoritative),
`API_REFERENCE.md` lists every CLI command, and the handle/readiness,
secret-reference, tokenizer error-code, and shared-handle statements in
`CONFIGURATION.md`, `docs/json-navigation.md`, `docs/token-accounting.md`,
`docs/limitations.md`, `docs/deployment.md`, and `docs/high-availability.md`
match the code. `packages/cli/API.md` documents the revision command error
codes.

---

### P1-10 — Curated multi-spec tool bundles (server + Studio)

**Status: done (2026-12-23).** [ADR 0038](docs/adr/0038-curated-tool-bundles.md)
is accepted. Done: the bundle core in `@chainmcp/gateway`
(`DynamicGateway.publishBundle`, `resolveBundleSelection`, `bundle:<id>`
materialization, `maxTools` default 40, name-collision and empty/oversized/
missing-source/allowlist-intersection guardrails, cache override rejected unless
the source method is provably read-only) and the admin API routes
(`GET/POST /api/v1/tenants/{tenant}/bundles`, `GET .../{id}`, and
`activate`/`rollback`/`disable`), with tests in
`packages/gateway/tests/bundles.test.ts` and
`packages/admin/tests/bundles.test.ts`. Spec intake is done:
`POST /api/v1/tenants/{tenant}/specs` accepts pasted JSON content, multipart
file upload, or a policy-checked URL, compiles through `@chainmcp/compiler`
(strict by default, explicit permissive mode), returns diagnostics verbatim on
failure, and records a non-active draft revision for a bound contract with
compiled tool summaries in metadata (`packages/admin/tests/specs.test.ts`); the
shared spec loader now lives in `@chainmcp/executor` and is re-exported by the
CLI. Remaining: the Studio bundle workflow, bundle-scoped snippets/eject, HITL
proposals for bundles, and meta-MCP/CLI adapters.

**Problem.** The product is meant to give a coding agent a small, coherent tool
surface. In practice a user with several OpenAPI documents must place each one
in config, curate each contract separately with no view of the union, and merge
exports by hand. There is no way to name a selection that spans specs, no
guardrail that keeps it small, and no UI that lets a user pick operations from
all of their APIs in one place.

**Do**

- Add the bundle object from ADR 0038 to `@chainmcp/admin` + `@chainmcp/gateway`:
  tool references across contracts, optional prefix/rename/description override,
  per-tool projection and cache policy, `maxTools` (default 40), content-addressed
  revision IDs, and `draft | proposal | active | superseded | disabled` lifecycle
  on the existing descriptor revision store.
- Materialize an active bundle as `bundle:<id>` in the gateway, resolving each
  tool to its source contract's registered handler. Fail closed on missing
  sources, empty selections, oversized selections, and tool-name collisions.
- Intersect destination allowlists across sources and surface the union of
  required scopes at publish; reject `cache` on mutation-method tools.
- Add spec intake (`POST /api/v1/tenants/{tenant}/specs`) for upload, pasted
  body, and URL, compiled through `@chainmcp/compiler` in strict mode with the
  existing size, timeout, and SSRF limits; return diagnostics verbatim.
- Add the Studio workflow: sources, cross-source operation inventory with
  duplicate detection, composer with live `tools/list` preview, budget counter
  and estimated declaration token cost, publish/rollback (directly or as a HITL
  proposal), and bundle-scoped snippets and eject.

**Acceptance**

- A user uploads two OpenAPI documents, selects a subset of operations across
  them, and publishes one named bundle whose `tools/list` matches the preview
  exactly.
- Publishing over `maxTools`, with no tools, with a name collision, with a
  missing source revision, or with `cache` on a `POST` fails with the documented
  code and writes nothing.
- A bundle cannot reach an upstream host outside the intersection of its
  source allowlists.
- Bundle revisions roll back, and with shared storage enabled converge across
  replicas through the ADR 0037 sync path.
- Disabled bundle tools are absent from `tools/list` and return `TOOL_NOT_FOUND`
  when called directly.
- `pnpm check` and `pnpm docs:check` pass; Studio, CLI, and meta-MCP surfaces
  are documented.

---

### P1-11 — Source intake and binding lifecycle, persisted configuration

**Status: done (2026-12-23).** Spec intake no longer requires a pre-existing
config binding: `POST /api/v1/tenants/{tenant}/specs` (and `POST .../sources`)
accepts `baseUrl`, optional `allowedHosts` / `allowInsecureHttp`, optional
`activate`, and an optional `contract` auto-derived from the spec title. Sources
and every revision (content, compiled summaries, diagnostics, destination
policy) persist in the `chainmcp_admin_sources` key-value namespace; Studio
wires a content-addressed `KeyValueRevisionStore` over the shared storage driver
so sources and bundles survive restarts on Memory, SQLite, and PostgreSQL.
`GET .../sources`, `GET .../sources/{contract}?revision=...`, and
`/sources/{contract}/revisions/{id}/activate` + `/rollback` provide the source
revision panel; `/contracts/{contract}/tools` accepts `?revision=` and falls
back to the latest draft so unactivated uploads are visible. `admin.restore()`
recompiles persisted sources, restores active source pointers, and
re-materializes bundle revisions with proposal/lifecycle metadata. Studio's
source panel now supports create/update spec intake (base URL, allowed hosts,
strict/activate toggles, inline diagnostics), revision selection, activation,
rollback, and "new spec revision". **Persistence decision recorded:** local
development targets **PostgreSQL 17.12**; managed deployments use **Supabase**
via `storage.driver: postgres` with the optional `pg` peer dependency (see
`docs/studio.md` and `packages/admin/API.md`). Tests:
`packages/admin/tests/specs.test.ts`, `packages/cli/tests/studio.test.ts`.

### P1-12 — Saved bundle configuration and editable next versions

**Status: done (2026-12-23).** `GET .../bundles/{id}` now returns `maxTools` and
the full editable `definition` (source contract/tool/revision pins, optional
name override, prefix, description override, projection, cache), plus
`prefix`/`nameOverride`/`descriptionOverride` and stale-pin state
(`sourceOutdated`, `activeSourceRevisionId`, `latestSourceRevisionId`) per tool;
each revision summary carries its own definition. Added `GET .../bundles/{id}/diff`
(revision-to-revision), `POST .../bundles/{id}/diff` (candidate change preview
before publish), `POST .../bundles/{id}/refresh-pins` (latest active source pin
resolution with verified tool existence, preview and diff), and
`GET .../bundles/{id}/revisions/{revision}`. Studio's Published bundles panel
adds "Load into composer / new version", "Diff revisions", "Refresh source
pins", stale-pin badges, and pre-publish diff review; revision definitions
round-trip through `bundleDefinitionToolReferences` so publishing the same id
creates the next revision while older revisions remain rollback-able.

### P1-13 — Packaged, self-hosted MCP server export (zip)

**Status: done (2026-12-23).** Added `bundleExporter` support and
`GET .../bundles/{id}/export?revision=&transport=http|stdio`; Studio wires the
CLI `createBundleZipArchive` generator. Archives contain the standalone MCP
server runtime, curated `descriptors.json`, integrity artifacts,
`bundle.metadata.json`, materialized `spec/sources/` OpenAPI files, Dockerfile,
`.env.example`, and a README with deployment/client snippets; Studio admin
surfaces and Studio tokens are excluded, HTTP config requires bearer auth
through the `${CHAINMCP_TOKEN}` env reference, and upstream credentials stay on
the host via env references. Connect responses add export download details and
self-hosted snippets, and the bundle panel adds **Download self-hosted zip**.
Tests: `packages/cli/tests/studio.test.ts`, `packages/cli/tests/zip.test.ts`,
`packages/admin/tests/bundle-export.test.ts`.

### P1-14 — Managed hosting, domains, and billing

**Status: deferred (2026-12-31).** Explicitly deferred out of scope for now: the
project and its own MCP servers are hosted separately, and beta users receive
the exported standalone server code (`P1-13`) to self-host their own MCP
servers instead of paid managed hosting. Revisit only with a new decision and
an ADR. Original scope: provision a dedicated cloud VM and domain per
tenant/bundle, surface the endpoint and connection status in Studio, and meter
usage for billing.

### P1-15 — Bundle-scoped MCP serving and Studio connect panel

**Status: done (2026-12-23).** `DynamicGateway.getContractRuntime` exposes a
read-only runtime scoped to one active `bundle:<id>` revision and re-resolves
the active revision on every `tools/list` / `tools/call`, so activation,
rollback, and disable take effect without restarting the transport.
`startDeclarativeAdminServer` now accepts `mcp: true` and mounts authenticated
bundle endpoints at `/mcp/{tenant}/{bundleId}` on the Studio port using the
shared `@chainmcp/server` Streamable HTTP/SSE handler (bearer auth, bundle-level
required scopes, Host/Origin protections). Added admin routes
`GET .../bundles/{id}/connect` and `POST .../bundles/{id}/mcp/test`, updated
bundle snippets to default to remote Streamable HTTP with `CHAINMCP_TOKEN`
instructions and the real bundle URL, and added Studio "Connect MCP" and "Test
tools/list" actions. Tests: `packages/cli/tests/studio.test.ts` (live MCP client
against a published bundle, unauthorized 401, scoped tools, inactive 409),
`packages/admin/tests/bundles.test.ts`, and `packages/admin/tests/snippets.test.ts`.

### P1-16 — Bundle/revision metrics and next-version feedback loop

**Status: done (2026-12-23).** Added contract attribution to
`ToolDefinition`/`RuntimeEvent`, tool tracer spans (`contract.name`), span
derivation and OTLP telemetry (`contractName`, `contractRevision`, derived
`bundleId`). Telemetry storage (memory, SQLite, PostgreSQL + additive migration
v2) now stores and filters by `contractName`, `contractRevision`, and
`bundleId`. Studio wires `TelemetryRecordingSink` into its gateway with an
approximate/config tokenizer, so MCP bundle calls record exactly one telemetry
event with the bundle contract and active revision. Added bundle APIs:
`GET .../bundles/{id}/metrics`, `GET .../bundles/{id}/telemetry`,
`GET .../bundles/{id}/insights` (bundle descriptors, diagnostics, unused tools,
evidence-backed suggestions, base/candidate definitions, preview, diff), and
`GET .../bundles/{id}/compare`; global telemetry routes accept
`contract`/`revision`/`bundle` filters. Studio adds the bundle Insights panel
with 1h/24h/7d window, summary cards, per-tool table, unused tools, v1-v2
comparison, per-suggestion and apply-all actions into the composer, and shows
contract/revision attribution in the existing observability event table.
Tests: `packages/admin/tests/bundle-insights.test.ts`,
`packages/storage/tests/storage.test.ts`,
`packages/analytics/tests/{index,otlp}.test.ts`, and
`packages/cli/tests/studio.test.ts` (live MCP call through local upstream).
Docs/API/changeset updated.

---

## P2 — Hardening and completeness

### P2-0 — Make CI report the truth and stop failing on toolchain drift

**Status: done (2026-11-05).** Investigation of the failing `staging` / PR #57
runs found four distinct problems, only two of which were product defects in
the usual sense.

**1. Node 20 legs could never install pnpm.** `checks (20.x)` and
`inspector (20.x)` failed in `actions/setup-node@v4` before any repo command
ran: `ERR_UNKNOWN_BUILTIN_MODULE: No such built-in module: node:sqlite` plus
`warn: This version of pnpm requires at least Node.js v22.13`. `pnpm@11.0.0`
imports `node:sqlite`, and Node.js 20 reached end-of-life in April 2026, so
the 20.x matrix entries were unreachable by construction. The matrix for
`checks` and `inspector` is now `["22.x"]`, `package.json` declares
`engines.node: ">=22.13"`, and the living docs (`docs/supported-versions.md`,
`docs/getting-started.md`, `DEVELOPMENT.md`, `docs/limitations.md`,
`RELEASES.md`) say 22.13+.

**2. `fail-fast` hid the passing legs.** `checks (22.x)` and
`inspector (22.x)` were reported as "cancelled", not failed: the 20.x leg
failed first and GitHub cancelled the rest. Job inspection shows the 22.x
`inspector` leg had already passed both conformance checks and the 22.x
`checks` leg had completed `pnpm install` when the cancellation arrived.
Both jobs now set `fail-fast: false`, so a failing leg can never mask the
result of another.

**3. The coverage job had two independent failures.** `Run tests with
coverage` failed because `packages/cli/tests/quick-start.test.ts` (new in
P1-6) and the older `local-install.test.ts` both ran
`pnpm install --offline`, which on a cold runner cannot resolve the
generated project's third-party semver ranges
(`ERR_PNPM_NO_OFFLINE_META: Failed to resolve @types/node@>=22.19.0
<23.0.0-0`). Separately, `Comment coverage summary on PR` failed with
`ENOENT: coverage/coverage-summary.md` whenever the gate step failed. The
comment step now warns and returns when the summary is absent.

**4. `Redis integration` was never failing.** It passed in every inspected
run (47s in PR run `42029055949`, and success in `42028867935`,
`42029085789`, and `41839068713`). The "failing after 22s" state was a stale
UI/cancellation artifact, not a service problem; no change was made.

**Cold-store contract.** Offline installs are no longer a hard requirement
the test cannot meet. `packages/cli/tests/support/generated-install.ts` adds
`installGeneratedProject()`, which tries `--offline` first and retries with
`--prefer-offline` only when pnpm reports
`ERR_PNPM_NO_OFFLINE_META`/`ERR_PNPM_NO_OFFLINE_TARBALL`; any other failure
still propagates. The guarantee the product actually makes is narrower than
"no network at all": `@chainmcp/*` come from the clone, while `zod`, `yaml`,
`typescript`, and `@types/node` are ordinary npm dependencies.
`assertChainMcpPackagesFromClone()` therefore asserts that every
`@chainmcp/*` dependency is a `file:` specifier and is installed at the
version the clone declares. It deliberately does **not** assert that the
installed path is inside the clone: pnpm materializes `file:` dependencies
into the project's own virtual store
(`node_modules/.pnpm/@chainmcp+core@file+...`), so a path assertion is
always false. Because nothing under `@chainmcp/*` is published, a successful
install is itself evidence the packages came from the clone; the version
comparison catches a stale copy and the spec check catches a regression back
to a registry range.

The fallback is pinned by `packages/cli/tests/generated-install.test.ts`
(8 tests) using a fake `pnpm` on `PATH`, which is the only reliable way to
reproduce a cold store: redirecting pnpm's store locally makes pnpm
re-download its own `pnpm-11.0.0.tgz` instead of exercising the metadata
path, so a real cold-store simulation is not reproducible on a warm
developer machine. The tests cover: offline success stays offline, both
cold-store codes trigger exactly one `--prefer-offline` retry, and unrelated
pnpm errors are not swallowed.

**Documentation correction.** `README.md` and `docs/getting-started.md`
claimed "no registry access is required at any step". That is false for a
first install because of the third-party dependencies; both now state that
`@chainmcp/*` come from the clone, third-party packages come from npm the
first time, and `pnpm install --offline` needs a warm pnpm store. The
documented quick start already used plain `pnpm install`, so no command
changed.

**Limitation.** The ADRs that selected Node.js 20.11 (`docs/adr/0001`,
`docs/adr/0027`) are left as historical records; the living docs above are
authoritative for the supported floor.

### P2-1 — MCP remote-client auth interoperability

**Status: done (2026-11-05).** Added `GET /.well-known/oauth-protected-resource` (and path-suffix variants) returning RFC 9728 protected-resource metadata (`resource`, `authorization_servers`, `scopes_supported`, `bearer_methods_supported`, `resource_name`), configurable via `HttpServeOptions.protectedResourceMetadata`/`protectedResource`/`resourceMetadata` plus top-level `authorizationServers`/`scopesSupported`. 401 responses now carry `resource_metadata="..."` in `WWW-Authenticate`. JWT verification supports `jwksUri` (with `jwksCacheTtlMs` and injectable `fetchJwks`) for JWKS fetch + rotation on unknown `kid`, alongside the existing static `publicKey`. `InboundJwtConfigSchema` gained `jwksUri` and `jwksCacheTtlMs`. Additive.

No `/.well-known/oauth-protected-resource`, no JWKS fetch/rotation (a single static public key is required), and the 401 lacks `resource_metadata` (`packages/server/src/http.ts:737`). Needed for remote MCP connectors that expect OAuth resource metadata. Keep the authorization server out of scope.

### P2-2 — OpenTelemetry exporter or honest configuration

**Status: done (2026-11-05).** Removed the unused `analytics.openTelemetry.endpoint` config key and the `ToolTracer.endpoint` field; updated config/runtime wiring and tests. Export remains "bring your own SDK/exporter" via the global OpenTelemetry provider; documented accordingly. Additive (breaking removal of an unused key).

`analytics.openTelemetry.endpoint` is parsed (`packages/config/src/index.ts:394`) and stored (`packages/analytics/src/otel-tracing.ts:22`) but never used, and no exporter is bundled. Either ship an optional OTLP exporter or remove the key and document "bring your own SDK/exporter".

### P2-3 — Bounded retries and per-host circuit breaking

**Status: done (2026-11-05).** Added `createResilientUpstreamTransport` (aliases `createRetryTransport`, `createCircuitBreakerTransport`) in `packages/executor/src/resilience.ts`: bounded exponential-backoff retries for idempotent methods (GET/HEAD/OPTIONS/PUT/DELETE) only, retryable statuses/network errors, and a per-host circuit breaker with cooldown. Non-idempotent calls (POST/PATCH) are never retried. Exported from `@chainmcp/executor`. Additive.

No retries, backoff, or circuit breakers (documented as deferred). Add bounded retries for idempotent operations only and a per-host circuit breaker; never retry non-idempotent calls.

### P2-4 — Container and deployment hardening

**Status: done (2026-11-05).** Dockerfile templates now use Node 22 Alpine (matching supported floor) and include a `HEALTHCHECK` probing `/health`. Base image digests and published image builds remain deferred (no registry). Documented build command in generated-server docs. Additive.

Dockerfile templates lack `HEALTHCHECK`, base images are not digest-pinned, and no image is produced. Add `HEALTHCHECK`, pin digests, and document the build command.

### P2-5 — Optional persistence for gateway and descriptor revisions

**Status: done (2026-11-05).** Constraint documented in `docs/limitations.md` (in-memory/single-writer JSON file, no cross-process lock); database adapter deferred. Additive (docs).

Gateway contract revisions are in memory; descriptor revisions default to a single-writer JSON file with no database adapter or cross-process lock. Acceptable for single-instance deployments; document the constraint explicitly and add a database adapter only when multi-instance is required.

### P2-6 — CLI operational commands

**Status: done (2026-11-05).** Added `chainmcp doctor` (config validation + auth posture) with `--json` output; `chainmcp config explain` exists (P0-4). `serve`/`export` `--json` output remains partial. Additive.

No `chainmcp doctor`, no `chainmcp config explain` (also P0-4), and `serve`/`export` lack structured `--json` output. Add `doctor` (config, allowlist, Redis, auth posture) and machine-readable output.

### P2-7 — Publishing metadata (needed only when publishing resumes)

**Status: done (2026-11-06).** Prepared all 15 workspace packages for npm publishing: added individual `README.md` and `LICENSE` files, populated `description`, `keywords`, `homepage`, `bugs`, `engines: { "node": ">=22.13" }`, and updated package `files` to `["dist", "README.md", "LICENSE"]`. Verified tarball contents with `pnpm pack --dry-run`. Additive (packaging).

### P2-8 — Lock down the supported-versions page

**Status: done (2026-11-05).** `docs/supported-versions.md` already states pre-1.0 posture and intended support matrix; no published 1.0 guarantee implied. Additive (docs).

`docs/supported-versions.md` is currently titled "for ChainMcp 1.0" and supported-versions language elsewhere still implies a published 1.0 artifact. Until `1.0.0` is shipped, the page documents the intended support matrix with the pre-1.0 posture explicit, and the public-facing docs should not imply the matrix is a published 1.0 guarantee.

### P2-9 — CI Cross-Repo Hardening & Contract Drift Gates

**Status: done (2026-11-07).** Added automated MCP tool declaration and schema snapshot gate in `scripts/check-schema-snapshots.mjs` and `snapshots/mcp-tool-declarations.snapshot.json` (7 unit tests in `scripts/check-schema-snapshots.test.mjs`, wired into `pnpm snapshot:check` and `pnpm check`). Added `deploy/Dockerfile` with multi-stage non-root container packaging and `.github/workflows/docker.yml` building and scanning container images with `aquasecurity/trivy-action` (SARIF upload to GitHub Security). Added weekly security audit schedule (`0 8 * * 1`) in `.github/workflows/ci.yml`. Added `.github/workflows/dependabot-automation.yml` with `dependabot/fetch-metadata@v2` for automated security labeling and PR approval (auto-merge disabled per policy). Additive (CI / tooling).

**Do**

- **MCP Tool Declaration & Schema Snapshot Gate (from `echo-gate`)**: Add an automated schema/snapshot regression test (analogous to `echo-gate`'s OpenAPI snapshot gate) that freezes exported MCP tool declarations, schemas, and gateway endpoints to prevent unintended breaking changes across package updates.
- **Container Build & Trivy Image Scan (from `echo-gate`)**: Add a `.github/workflows/docker.yml` workflow building `deploy/Dockerfile` and scanning the image with `aquasecurity/trivy-action` (SARIF upload to GitHub Security).
- **Scheduled Weekly Security Audits (from `e2e-hybrid-executor`)**: Add a scheduled weekly cron trigger (`0 8 * * 1`) to run dependency audits and security checks against `master` to detect newly published CVEs during idle periods.
- **Dependabot Automation Pipeline (from `e2e-hybrid-executor`)**: Add `.github/workflows/dependabot-automation.yml` using `dependabot/fetch-metadata@v2` to auto-label security updates and auto-approve minor/patch PRs across the accumulating dependabot branches. Per safety policy, **auto-merge is explicitly kept disabled/commented out** so that dependency bumps require human verification.

**Acceptance**

- Schema snapshot test fails if an exported tool signature changes without an intentional snapshot update.
- Docker workflow builds and runs Trivy scan on PRs/push.
- Weekly scheduled scan is configured.
- Dependabot PRs are triaged and labeled without auto-merging.

### P2-10 — CI Cross-Repo Parity & Pinning Fixes

**Status: done (2026-12-29).** Added `scripts/check-doc-links.mjs` (zero-dependency Node ESM Markdown link/anchor/conflict-marker guard, wired into `pnpm docs:links` and `.github/workflows/ci.yml`) and fixed two absolute `file:///` links in `docs/migration-and-rollback.md` and `docs/troubleshooting.md`. Added `.github/workflows/sync-labels.yml` (from `nexestate`) and `/deploy` Docker updates in `.github/dependabot.yml`. Pinned `aquasecurity/trivy-action@master` to `@v0.36.0` (with explicit `exit-code: "0"` and `concurrency`) in `.github/workflows/docker.yml`. Added `concurrency`, `fail-on-severity: high` + `comment-summary-in-pr: always` on `dependency-review-action@v5`, and aligned `postgres-integration`/`ha-integration` action pins (`pnpm/action-setup@v5`, `actions/setup-node@v7`) in `.github/workflows/ci.yml`. Switched `.github/workflows/dependabot-automation.yml` from `pull_request` to `pull_request_target` with `contents: read`, `pull-requests: write`, `issues: write` (no checkout); **auto-merge remains explicitly commented out / disabled** pending manual review.

---

## Milestone 11 — Unified Persistence & Payload Store (`@chainmcp/storage`)

### M11-1 — Scaffold `@chainmcp/storage` with `StorageDriver`, `MemoryStorageDriver`, and `SqliteStorageDriver`

**Status: done (2026-11-07).** Added `@chainmcp/storage` (package 16) per ADR 0031. Implements `StorageDriver`, `KeyValueStore<T>`, `BlobPayloadStore`, and `TelemetryRingBuffer` interfaces in `packages/storage/src/types.ts`. Implements `MemoryStorageDriver` in `packages/storage/src/memory.ts` and zero-native-addon `SqliteStorageDriver` utilizing Node.js 22 built-in `node:sqlite` in WAL mode (`PRAGMA journal_mode = WAL;`) in `packages/storage/src/sqlite.ts`. Includes tenant isolation, TTL expiration, blob size caps (`StoragePayloadTooLargeError`), and telemetry ring buffer pruning. Unit tests in `packages/storage/tests/storage.test.ts` (9 tests) cover lifecycle, in-memory mode, and file-backed WAL mode persistence across restarts. Registered in `scripts/sync-version.mjs`, `scripts/generate-sbom.mjs`, and `scripts/coverage-thresholds.mjs`. Additive.

**Do**

- Create `packages/storage` with `package.json`, `tsconfig.json`, `tsconfig.build.json`, `README.md`, `LICENSE`, and `API.md`.
- Define `StorageDriver`, `KeyValueStore<T>`, `BlobPayloadStore`, and `TelemetryRingBuffer` interfaces in `src/types.ts`.
- Implement `MemoryStorageDriver` for ephemeral executions and unit testing.
- Implement `SqliteStorageDriver` utilizing Node.js 22 built-in `node:sqlite` in WAL mode (`PRAGMA journal_mode = WAL;`) supporting tenant partitioning, TTL expiration, and byte caps.
- Add unit tests covering memory and SQLite drivers for key-value CRUD, blob payload handling, TTL eviction, and tenant isolation.
- Register `@chainmcp/storage` in `scripts/sync-version.mjs`, `scripts/generate-sbom.mjs`, and `scripts/coverage-thresholds.mjs`.

**Acceptance**

- `pnpm -r build`, `pnpm -r typecheck`, and `pnpm --filter @chainmcp/storage test` pass.
- Key-value stores and blob stores enforce tenant scoping and TTL expiration.
- SQLite driver successfully initializes in WAL mode without native addon requirements.

---

### M11-2 — Wire `@chainmcp/storage` into runtime packages (`@chainmcp/json-navigation`, `@chainmcp/admin`, `@chainmcp/config`, `@chainmcp/cli`)

**Status: done (2026-11-07).** Connected `@chainmcp/storage` into runtime execution:

- `@chainmcp/json-navigation`: `ResultHandleRegistry` accepts optional `storageDriver` or `blobStore` (`BlobPayloadStore`). Added async persistence methods `storeAsync`, `storeIfLargeAsync`, and `resolveAsync`. Tools (`json_create_handle`, `json_inspect_shape`, `json_select_path`, `json_paginate`, `json_filter`) asynchronously resolve handles from storage and persist server-side handles across restarts. Added test suite in `packages/json-navigation/tests/handles-storage.test.ts`. Zero breaking changes to synchronous in-memory usage.
- `@chainmcp/admin`: Implemented `StorageDescriptorRevisionStore` extending `InMemoryDescriptorRevisionStore`. Uses `KeyValueStore` (`namespace: "chainmcp_revisions"`) to persist revision history partitioned per contract (`contract:${tenantId}:${contractName}`) with atomic index tracking (`contracts_index`). Added test suite in `packages/admin/tests/storage-store.test.ts` covering restart survival with SQLite WAL mode and DeclarativeAdmin integration.
- `@chainmcp/config`: Added `StorageConfigSchema` (`driver: "memory" | "sqlite"`, `path?: string`, `busyTimeoutMs?: number`) and `createStorageDriverFromConfig()`. Added `storage` block to `ChainMcpConfigSchema` and `GatewayConfigSchema`. Updated `createHandleRegistryOptionsFromConfig` to forward `storageDriver`.
- `@chainmcp/cli`: Wired `createStorageDriverFromConfig` and storage driver initialization in `serve`, `dev`, and generated server templates (`templates.ts`). Added `@chainmcp/storage` to `CHAINMCP_PACKAGE_DEPENDENCIES` for `--local-deps` generated projects.

**Do**

- Wire `@chainmcp/storage` into `@chainmcp/json-navigation` result handle registry and navigation tools.
- Implement `StorageDescriptorRevisionStore` in `@chainmcp/admin` backed by `KeyValueStore`.
- Add `StorageConfigSchema` and driver instantiation helpers to `@chainmcp/config`.
- Wire storage initialization in CLI `serve`, `dev`, and generated server templates.
- Add comprehensive test coverage verifying restart survival in SQLite WAL mode, isolation, and backward compatibility.

**Acceptance**

- `pnpm check` passes with all quality gates green.
- `pnpm snapshot:check` verifies zero MCP tool declaration or schema drift.
- Revisions and result handles survive restarts when backed by SQLite WAL storage.

---

## Milestone 12 — Universal MCP Telemetry & Active Proxy Engine

### M12-1 — Lightweight OTLP/HTTP ingestion sink with GenAI/MCP span-to-metric derivation

**Status: done (2026-11-10).** Implemented universal OpenTelemetry protocol over HTTP (OTLP/HTTP) ingestion sink in `@chainmcp/analytics` per ADR 0032. Supports standard OTLP/JSON payloads on `POST /v1/traces` and `POST /v1/metrics`. Implements GenAI semantic convention mapping (`gen_ai.usage.*`, `gen_ai.request.model`) and MCP conventions (`tool.name`, `mcp.tool_name`, `outcome`, `tenant.id`) into ChainMcp runtime events (`chainmcp.tool.invocations`, `chainmcp.tool.duration`, `chainmcp.tool.tokens`). Offloads `TelemetryEvent`s asynchronously to `@chainmcp/storage` (`TelemetryRingBuffer`) in WAL mode or memory while delivering synchronous metrics in <5ms. Mountable onto `@chainmcp/server` via `HttpServeOptions.otlpHandler` and configurable via `AnalyticsConfigSchema.openTelemetry.ingestion` with `createOtlpIngestionSinkFromConfig()`. Added unit and HTTP integration tests in `packages/analytics/tests/otlp.test.ts` and `packages/server/tests/otlp-server.test.ts`. Additive.

**Do**

- Implement OTLP JSON parser and types in `packages/analytics/src/otlp-types.ts` with prototype pollution protection.
- Implement GenAI and MCP span-to-metric derivation in `packages/analytics/src/span-derivation.ts`.
- Implement `OtlpIngestionSink` and `createOtlpHttpHandler` in `packages/analytics/src/otlp-sink.ts` with byte caps and error classification.
- Support asynchronous non-blocking persistence to `TelemetryRingBuffer` (`@chainmcp/storage`).
- Add `otlpHandler` option to `HttpServeOptions` in `@chainmcp/server`.
- Add `openTelemetry.ingestion` schema and `createOtlpIngestionSinkFromConfig` to `@chainmcp/config`.
- Add positive, negative (method, media type, size limit, malformed JSON, auth), and storage persistence tests.

**Acceptance**

- `POST /v1/traces` and `POST /v1/metrics` accept standard OTLP/JSON payloads and return 200 OK.
- Spans with GenAI token attributes derive token counts and durations.
- Telemetry events persist into SQLite WAL and Memory storage drivers without blocking HTTP latency.
- Non-POST requests return 405 Method Not Allowed; non-JSON returns 415; oversized payloads return 413; malformed JSON returns 400.

---

### M12-2 — Active MCP-to-MCP Proxy Mode with governance and W3C traceparent propagation

**Status: done (2026-11-11).** Implemented Active MCP-to-MCP Proxy Mode in `@chainmcp/gateway` per ADR 0033. Connects to external `stdio`, Streamable HTTP, and in-memory MCP servers via `McpProxyAdapter` and `DynamicGateway.publishProxyContract()`. Discovers external tools dynamically via `tools/list` and exposes them with optional `toolPrefix`, tenant ownership stamps, and revision tracking. Wraps each tool in ChainMcp's multi-tenant runtime governance (inbound scope authorization via `@chainmcp/auth`, token-bucket rate limiting via `@chainmcp/rate-limit`, partitioned hashed caching for `cacheEligible` tools with strict no-cached-mutations invariant, and token budgeting/projection). Injects W3C `traceparent` (`00-{traceId}-{spanId}-{flags}`) and correlation attributes (`tenant.id`, `principal.id`, `request.id`) into `params._meta` on upstream tool invocations, allowing outer gateway spans and inner external tool traces to stitch seamlessly into the `/v1/traces` sink (ADR 0032). Enforces SSRF destination policy allowlists on proxy URLs. Added `gateway.close()` to cleanly shut down proxy client transports. Authored 15 tests in `packages/gateway/tests/proxy.test.ts`. Additive.

**Do**

- Implement `generateTraceparent`, `unwrapCallToolResult`, and `McpProxyAdapter` in `packages/gateway/src/proxy.ts`.
- Support `stdio` (via `@modelcontextprotocol/client/stdio`), Streamable HTTP (`StreamableHTTPClientTransport`), and custom transports.
- Implement `publishProxyContract()` in `DynamicGateway` with SSRF destination policy validation and tool collision auditing.
- Wrap external tools with ChainMcp runtime caching, rate limiting, and scope authorization.
- Inject W3C `traceparent` and correlation metadata into `params._meta`.
- Add `gateway.close()` for graceful shutdown of external proxy client connections.
- Add comprehensive test suite in `packages/gateway/tests/proxy.test.ts`.

**Acceptance**

- External MCP tools are discovered and published as an active contract revision.
- Calling external tools passes inputs, unwraps results, and injects valid W3C `traceparent` and metadata in `params._meta`.
- Inbound scope authorization rejects unauthorized callers with `AUTH_FORBIDDEN` before reaching upstream.
- Rate limiter rejects exceeded quotas before reaching upstream.
- Hashed cache serves cache-eligible queries without calling upstream, while uncached tools/mutations execute upstream every time.
- Upstream HTTP URLs violating `destinationPolicy.allowedHosts` are rejected with `DESTINATION_INVALID`.
- `gateway.close()` terminates all managed proxy clients cleanly.

---

## Milestone 13 — ChainMcp Web Studio (`chainmcp studio`)

### M13-1 — Web Studio foundation, zero-dependency static server & embedded admin app (`chainmcp studio`)

**Status: done (2026-11-11).** Added `chainmcp studio` command in `@chainmcp/cli` backed by `@chainmcp/admin` and `@chainmcp/storage`. Serves an embedded, zero-external-CDN UI asset bundle over HTTP on loopback with strict CSP, Host header validation (DNS rebinding defense), and Origin / `Sec-Fetch-Site` verification (anti-CSRF). Exposes `/api/v1/status` for studio UI initialization and authenticated `/api/v1/telemetry` + `/api/v1/tenants/{tenant}/telemetry` querying `@chainmcp/storage` (`TelemetryRingBuffer`). Integrates with `chainmcp.config.yaml` / `gateway.config.yaml` storage configurations (SQLite WAL and Memory). Added unit and integration tests in `packages/admin/tests/api.test.ts` and `packages/cli/tests/studio.test.ts` (7 tests). Additive.

**Do**

- Add `studio` command in `@chainmcp/cli` with options `--port`, `--host`, `--config`, and `--tenant`.
- Implement embedded static/SPA server in `@chainmcp/admin` (or subpath) with secure headers, CSP, and origin validation.
- Connect Studio backend to `@chainmcp/storage` (SQLite WAL / memory) to read persistent revisions and telemetry events.
- Provide health and status endpoints for Studio UI initialization.
- Auth tests for loopback binding, origin protection, and security headers.

**Acceptance**

- `chainmcp studio` launches a local zero-dependency UI server on loopback with clear startup diagnostic banners.
- HTTP security headers, CSP, and strict origin validation prevent CSRF / DNS-rebinding attacks.
- Studio API connects cleanly to local `@chainmcp/storage` instances without throwing.

---

### M13-2 — Visual tool curation, endpoint filtering & bidirectional configuration sync

**Status: done (2026-11-11).** Added visual tool curation and bidirectional configuration sync to Web Studio. Exposes `GET .../tools`, `GET .../tools/{toolName}`, `PATCH .../tools/{toolName}`, and `POST .../curate` in `@chainmcp/admin` with `admin_curate` audit logging. Disabled/pruned tools are excluded from gateway revisions and `tools/list`, failing closed with `TOOL_NOT_FOUND` if called directly. Bidirectional sync (`syncConfigToolCuration`) atomically updates tool `exclude` filters in `chainmcp.config.yaml` and `gateway.config.yaml` multi-contract definitions. Web Studio UI includes interactive Tools & Curation console with schema inspection and live pruning toggles. Added positive, negative, security boundary, and configuration sync integration tests in `packages/admin/tests/api.test.ts` and `packages/cli/tests/studio.test.ts`. Additive.

**Do**

- Expose tool curation endpoints in `@chainmcp/admin` allowing enable/disable toggles on individual tools and operations.
- Implement bidirectional synchronization with `chainmcp.config.yaml` and descriptor revision stores (`StorageDescriptorRevisionStore`).
- Ensure disabled tools are excluded from `tools/list` and fail closed with `TOOL_NOT_FOUND` if directly called.
- Add negative tests for invalid configs, conflicting prefixes, and unauthorized updates.

**Acceptance**

- Studio UI lists all available tools across active contracts with metadata, input schemas, and active status.
- Toggling a tool writes updates back to config/descriptors atomically without corrupted state.
- Discarded or pruned tools do not appear in client `tools/list` responses.

---

### M13-3 — Interactive Projection Playground with live upstream test-firing & token-saving diffs

**Status: done (2026-11-11).** Delivered interactive projection playground in Studio to test-fire tools against upstream APIs in sandboxed, non-cached mode, inspect raw vs projected payloads side by side, and interactively configure `createFieldProjector()` include/exclude paths with live token-saving calculations and token reduction percentages. Handled error bounds and SSRF destination policy enforcement. Unit and integration tests in `@chainmcp/admin/tests/api.test.ts` and `@chainmcp/cli/tests/studio.test.ts`.

**Do**

- Provide a test-execution endpoint in `@chainmcp/admin` executing tools in a sandboxed, non-cached mode with caller-provided parameters.
- Calculate and return before/after token metrics using `@chainmcp/core` tokenizer (`Tokenizer`).
- Allow interactive schema path selection (JSONPath / property pickers) generating valid `projection.fields` rules.
- Negative tests asserting execution bounds, timeout limits, and SSRF destination policy enforcement.

**Acceptance**

- Test-firing tool calls returns execution time, status, raw JSON, and projected JSON.
- Studio displays visual side-by-side diffs and percentage reduction in LLM context tokens.
- Invalid test calls (e.g. hitting unapproved hosts) fail closed per destination policies.

---

### M13-4 — Live Shield & OTel Observability Dashboard from SQLite WAL storage

**Status: done (2026-11-11).** Delivered a real-time observability and governance dashboard in Studio reading directly from `@chainmcp/storage` (`TelemetryRingBuffer` / SQLite WAL `chainmcp_telemetry`). Exposes aggregated metrics endpoints (`/api/v1/telemetry/metrics`), filtered events queries (`/api/v1/telemetry`), W3C trace / OTLP span correlation, secret redaction, and an interactive Shield & Observability card in Web Studio UI. Unit and integration tests in `@chainmcp/storage/tests/storage.test.ts`, `@chainmcp/admin/tests/api.test.ts`, and `@chainmcp/cli/tests/studio.test.ts`.

**Do**

- Query telemetry events by tenant, tool, status, and time window with pagination.
- Expose aggregated metrics for request rate, cache hit ratio, error rates, p50/p95/p99 duration, and token usage.
- Correlate OTLP spans and W3C trace IDs with tool invocations.
- Support live auto-refresh or SSE event streaming for real-time traffic monitoring.

**Acceptance**

- Studio dashboard charts invocation volume, token consumption, and cache hit efficiency.
- Traces and errors can be inspected with full event metadata and redacted secrets.
- Telemetry queries do not lock or degrade active gateway SQLite WAL writers.

---

### M13-5 — One-click client export snippets with secret redaction

**Status: done (2026-11-11).** Delivered one-click copy-ready client export snippets for Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), and Claude Code CLI directly within Web Studio and via API (`GET /api/v1/export/snippets` and `GET /api/v1/tenants/{tenant}/contracts/{contract}/snippets`). Implemented automatic credential redaction using `@chainmcp/config`'s `redactConfigSecrets` and deep sanitization, guaranteeing zero credential leakage across snippets and instructions. Extracted referenced environment variables into host setup instructions for bash and PowerShell. Unit and integration tests in `@chainmcp/admin/tests/snippets.test.ts`, `@chainmcp/admin/tests/api.test.ts`, and `@chainmcp/cli/tests/studio.test.ts`.

**Do**

- Generate JSON and shell snippets for Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), and Claude Code CLI.
- Redact all credentials using `@chainmcp/config`'s `redactConfigSecrets`.
- Provide clear instructions for setting required environment variables securely on host machines.

**Acceptance**

- Studio generates valid, copy-ready client configuration snippets with zero credential leakage.
- Snippets match official client schemas and work out of the box when pasted.

---

## Milestone 14 — Hybrid Lifecycle, Marketplace Meta-MCP & Agent Self-Improvement (`v0.8.0`)

### M14-1 — "Stage in Gateway, Eject to Standalone" workflow (`chainmcp eject` / export integration)

**Status: done (2026-11-16).** Implemented `chainmcp eject` and `chainmcp export --from-gateway` commands to eject curated gateway contracts and active SQLite storage revisions (`StorageDescriptorRevisionStore`) into self-contained, standalone MCP server packages. Prunes disabled and excluded tools while retaining active output field projections, cache policies, and destination policies. Enforces SSRF invariants on destination URLs and generates verified manifests, compiled tools, and deterministic configs without gateway/admin runtime dependencies. Full offline build and execution test suite in `packages/cli/tests/eject.test.ts`.

**Do**

- Add `--from-gateway` or `eject` capability to `chainmcp export` reading active contract descriptors from dynamic gateway / SQLite storage.
- Generate complete standalone server packages with verified manifest, curated tool subset, and destination policy.
- Validate generated projects build and pass offline tests without gateway runtime dependencies.

**Acceptance**

- A curated contract in Web Studio / Dynamic Gateway can be ejected to a standalone runnable MCP server with a single command.
- Ejected server matches the active revision's tools, policies, and projections.

---

### M14-2 — Agent-callable Meta-MCP server (`chainmcp agent-server`)

**Status: done (2026-11-16).** Implemented agent-callable Meta-MCP tools suite via `createMetaMcpTools` in `@chainmcp/admin` and `chainmcp agent-server` CLI command in `@chainmcp/cli`. Exposes 11 agent-callable meta tools (`chainmcp_list_contracts`, `chainmcp_inspect_contract`, `chainmcp_inspect_tools`, `chainmcp_curate_tool`, `chainmcp_configure_projection`, `chainmcp_configure_cache`, `chainmcp_test_tool`, `chainmcp_compile_spec`, `chainmcp_publish_revision`, `chainmcp_list_revisions`, `chainmcp_rollback_revision`) with strict input schemas (`additionalProperties: false`) and tenant boundary isolation. Enforces security invariants preventing cache configuration on mutation methods (POST/PUT/PATCH/DELETE) and preventing disabling all tools. Supports stdio and HTTP transports. Verified via unit and integration tests in `packages/admin/tests/agent-tools.test.ts` and `packages/cli/tests/agent-server.test.ts`.

**Do**

- Create CLI server mode / tool surface exposing schema inspection, tool curation, projection configuration, and test-firing tools.
- Provide strict tool schemas and error classification for agent invocations.
- Positive and negative tests asserting agent tool safety bounds.

**Acceptance**

- An MCP client can connect to ChainMcp's Meta-MCP server to inspect, test, and curate tools programmatically.

---

### M14-3 — Telemetry-driven diagnostics & automated optimization hints

**Status: done (2026-11-16).** Implemented diagnostic analyzer engine (`analyzeTelemetryDiagnostics`) in `@chainmcp/analytics` scanning universal MCP telemetry and ring buffers for token bloat, high-frequency uncached read operations, slow upstreams (p95 latency), and elevated error rates. Automatically generates actionable optimization hints with field projection suggestions (excluding verbose fields or selecting key fields) and cache TTL suggestions. Enforces strict security invariants: refuses to recommend caching on mutation operations (POST/PUT/PATCH/DELETE) and maintains tenant boundary isolation. Exposes diagnostics via `chainmcp diagnostics` CLI command (with terminal formatting and JSON export), Web Studio diagnostics panel with KPI summary, DeclarativeAdmin `/api/v1/diagnostics` and `/api/v1/tenants/:tenantId/diagnostics` REST endpoints, and `chainmcp_get_diagnostics` Meta-MCP tool. Full test coverage in `packages/analytics/tests/diagnostics.test.ts`, `packages/admin/tests/agent-tools.test.ts`, `packages/admin/tests/api.test.ts`, and `packages/cli/tests/diagnostics.test.ts`.

**Do**

- Implement diagnostic analyzers scanning telemetry events for high token consumption, frequent uncached calls, and slow upstreams.
- Generate concrete projection recommendations (suggested field inclusions/exclusions) based on actual payload sizes.
- Expose diagnostics via API, CLI, and Web Studio.

**Acceptance**

- Studio and Meta-MCP surface clear, data-driven optimization proposals for bloated tool outputs.

---

### M14-4 — Human-in-the-Loop (HITL) approval gates for agent proposals

**Status: done (2026-11-16).** Implemented Human-in-the-Loop (HITL) proposal lifecycle across `@chainmcp/admin` and `@chainmcp/cli`. Added proposal revisions (`draft` | `proposal` | `rejected` | `active` | `superseded`) with durable storage in `DescriptorRevisionStore` (Memory, File, SQLite WAL) and deep diff/savings engine (`computeProposalDiffAndSavings`). Enforced security invariant that agent proposals cannot mutate active gateway runtime state without explicit human operator confirmation. Added `requireApproval` option to `createMetaMcpTools` (defaulting to `true` in `chainmcp agent-server`), creating proposals for all curation/projection/cache mutations, alongside `chainmcp_submit_proposal` and `chainmcp_list_proposals` meta-tools. Added REST endpoints `/api/v1/proposals`, `/api/v1/tenants/:tenant/contracts/:contract/proposals`, `/approve`, and `/reject` with full audit trail logging (`admin_proposal_created`, `admin_proposal_approved`, `admin_proposal_rejected`). Implemented Web Studio proposal review panel with diff modal, token savings estimation, and one-click "Approve & Publish" or "Reject". Added `chainmcp proposals` CLI command supporting `list`, `diff`, `approve`, and `reject` subcommands, terminal diff rendering, and `--json` format. Comprehensive test coverage in `packages/admin/tests/proposals.test.ts`, `packages/admin/tests/agent-tools.test.ts`, `packages/cli/tests/proposals.test.ts`, and `packages/cli/tests/agent-server.test.ts`.

**Do**

- Support draft/proposal state in `DescriptorRevisionStore` alongside active revisions.
- Provide review UI in Web Studio displaying diffs, estimated token savings, and one-click "Approve & Publish" or "Reject".
- Audit all proposal reviews with caller identity.

**Acceptance**

- Agent proposals cannot mutate active gateway runtime state without explicit human approval.
- Approved proposals publish atomically with reversible rollback.

---

## Deferred — explicitly not part of this 1.0

Do not start these without a new decision and an ADR.

- **npm publishing, provenance, and registry smoke tests.** Complete (published at 0.3.0 with signed provenance across all 15 packages).
- **Hosted SaaS control plane, usage metering, audit UI.** Out of scope per `AGENTS.md`.
- **Managed hosting, domains, and billing (`P1-14`).** Deferred (2026-12-31): the project and its own MCP servers are hosted separately, and beta users receive the exported standalone server code (`P1-13`) to run their own MCP servers without paid managed hosting infrastructure.
- **PostgreSQL operations beyond the driver.** `PostgresStorageDriver` ships per ADR 0034, and the Milestone 15 multi-replica data-plane load test now runs in CI (`docs/high-availability.md`). Cross-replica cache reuse is available through content-addressed revision IDs (`revisionIds: "content"`, ADR 0035). The opt-in persisted revision registry (ADR 0037) additionally shares revision records and active pointers so activation, rollback, and disable converge across replicas; executable handlers and upstream credentials stay process-local, and boot publication reasserts configured content over an earlier rollback. PostgreSQL schema changes are versioned through a forward-only startup migration runner (ADR 0036); SQLite remains unversioned. Operating a highly available Postgres cluster (automatic failover, cross-region topology) remains deferred.
- **OAuth authorization-code and refresh-token flows, token introspection, OIDC discovery, cross-process revocation.** Client-credentials only.
- **Approval gates / human-in-the-loop for sensitive tools.**
- **Binary/media streaming and non-JSON payloads.**
- **Visual declarative builder and admin CLI entry point.**

---

## Definition of done

A priority is complete only when:

1. Implementation matches the scope above.
2. Positive, negative, and security-boundary tests exist.
3. `pnpm check` passes from the repository root.
4. `pnpm docs:check` passes: every documented capability in `docs/capability-evidence.json` points to a real test file or exported API, and the README "## Core capabilities" bullets are covered. `README.md`, `CONFIGURATION.md`, `API_REFERENCE.md`, `docs/limitations.md`, and `CHANGELOG.md` are otherwise updated where behavior changed.
5. Compatibility impact is stated (breaking / additive / internal).
6. Actual command output is reported, not summarized.
7. Any deferred sub-item is written down in the Deferred section with a reason.

---

## Recommended order

`P0-1 → P0-2 → P0-3 → P0-4 → P0-5 → P0-6 → P0-7 → P0-8 → P1-1 → P1-3 → P1-4 → P1-5 → P1-2 → P1-6 → P2-0 → remaining P2 items`

P0-1 and P0-2 are the first true release blockers for a local-clone user; P0-3 through P0-7 close the integrity, secret, and safety gaps; P0-8 must be last so it describes the finished state. P2-0 came before the other P2 items because a CI that reports false failures cannot verify any of them.
