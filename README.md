# ChainMcp

**Turn API contracts into Model Context Protocol (MCP) servers.**

ChainMcp
is an open-source TypeScript/Node.js toolkit that converts API contracts into MCP tools and provides a shared runtime for security, caching, token accounting, rate limiting, and observability.

## Vision

A developer provides an OpenAPI contract or writes a simple TypeScript tool. ChainMcp validates it, generates discoverable MCP tools, and makes them available through a standalone server or a dynamic gateway.

ChainMcp is more than an API-to-MCP code generator: it is an enterprise execution and policy layer for Model Context Protocol servers.

```mermaid
flowchart LR
    LLM["AI Client (Claude / Cursor)"] <-->|"MCP Protocol (stdio/SSE)"| ChainMcp["ChainMcp Runtime"]
    ChainMcp <-->|"SSRF Guard & Auth"| API["Upstream APIs & Microservices"]

    subgraph SecurityShield["ChainMcp Security & Policy Shield"]
        Auth["Inbound Auth & Scope Verifier"]
        Rate["Rate & Concurrency Limits"]
        Cache["Hashed Partition Cache"]
        Projection["Token Budget & Field Projection"]
    end
```

## Quick Start (npm Registry)

The latest published npm release under the `@chainmcp` scope is `0.10.0`. This repository is on `0.11.0`, which is prepared for publishing but is not on the registry yet, so `npx @chainmcp/cli` installs `0.10.0` and its older command set. To run the current tree, use [Quick Start (Local Clone)](#quick-start-local-clone) instead.

### 1. Initialize a Project from an OpenAPI Spec

```bash
npx @chainmcp/cli init --spec ./openapi.yaml
# Or directly from an HTTPS URL:
npx @chainmcp/cli init --spec https://api.example.com/openapi.yaml
```

### 2. Validate and Build

```bash
cd ./my-mcp-server
pnpm install
npx @chainmcp/cli validate
npx @chainmcp/cli build
```

### 3. Connect to Claude Desktop or Your AI IDE

Add the built server to your `claude_desktop_config.json` (replacing with your project's absolute path):

```json
{
  "mcpServers": {
    "my-api": {
      "command": "node",
      "args": ["/absolute/path/to/my-mcp-server/dist/server.js"]
    }
  }
}
```

Or install the CLI globally (`npm install -g @chainmcp/cli`), then use `"command": "chainmcp"` and `"args": ["serve"]`.

## Quick Start (Local Clone)

You can also run ChainMcp from a local repository checkout:

```bash
# 1. Clone and build the repository
git clone https://github.com/chrisindark/chain-mcp.git
cd chain-mcp
pnpm install
pnpm build

# 2. Generate a standalone server project outside the workspace.
#    --local-deps records the clone root explicitly, writes relative file:
#    dependency specifiers, and adds a pnpm-workspace.yaml override block.
node packages/cli/dist/bin.js init \
  --spec ./examples/petstore/openapi.yaml \
  --output ../my-mcp-server \
  --local-deps "$PWD"

# 3. Install, build, and run the generated server (stdio MCP server)
cd ../my-mcp-server
pnpm install
pnpm build
pnpm start        # stdio MCP server
```

> [!NOTE]
> `--local-deps` is required when running from a clone because linked workspace
> packages declare their siblings as `workspace:*`, which pnpm cannot resolve outside the
> monorepo. Local mode never infers a repository from the current working
> directory: pass the clone root with `--local-deps`.
> Projects generated **inside** the monorepo can use `--workspace-deps` to
> keep `workspace:*` specifiers.

Open Claude Desktop or your AI IDE. Your API tools appear automatically in
the tool inventory. The full literal sequence above is executed end to end by
`packages/cli/tests/quick-start.test.ts`.

## Core capabilities

- **Contract compilation and execution:** OpenAPI 3.x to MCP tool definitions with bounded upstream HTTP.
- **Generated servers:** Portable projects that run independently.
- **Dynamic gateway:** Load and serve multiple versioned API contracts.
- **Curated tool bundles:** Named, revisioned selections of tools drawn from several contracts, served as one small surface (`bundle:<id>`) with allowlist intersection and a `maxTools` guardrail.
- **Token accounting:** Resource-bounded execution with token budgets; counts are labeled estimates unless an exact tokenizer module or factory is configured.
- **Smart caching:** TTLs, authorization-aware cache keys, and response projection.
- **Authentication:** Separate inbound MCP authorization from upstream API credentials.
- **Rate limiting:** Tenant, principal, and tool-level quotas.
- **Analytics:** Usage, latency, failures, cache performance, and token metrics.
- **JSON navigation:** Bounded pagination, path selection, shape inspection, and filtering of JSON documents, supplied inline or by an opaque tenant-/principal-scoped result handle minted once via `json_create_handle`, so large payloads are stored server-side instead of being pasted back.

## Product principles

1. Open-source core with no mandatory hosted dependency.
2. Generated and dynamic servers share the same runtime.
3. Security-sensitive behavior defaults to deny or bypass.
4. All network and resource consumption is bounded.
5. Every public capability has tests and documentation.
6. The project never claims an unimplemented capability is production-ready.

## Intended technology

- TypeScript and Node.js
- pnpm workspaces
- Official TypeScript MCP SDK
- Zod for runtime validation
- Node.js `http` for HTTP services
- Redis as an optional distributed cache and rate-limit backend
- The OpenTelemetry API for metrics and tracing (deployments bring their own
  exporter and SDK; no exporter or Prometheus endpoint is bundled)

These are initial architectural choices and may change through documented architecture decision records. A PostgreSQL storage driver ships as an optional peer dependency (`pg`) for multi-replica deployments and applies versioned schema migrations on startup (ADR 0036); there is still no separate database metadata store. See `docs/limitations.md`.

## Repository documentation

- **`PRIORITIES.md`**: Active work queue for the local-first 1.0, ordered high to low priority (supersedes the retired remediation plan and raw triage).
- **`docs/product-guide.md`**: Complete plain-English product guide, visual architecture, metrics, caching, and adoption
- **`docs/README.md`**: Complete documentation index and topic map
- `ROADMAP.md`: historical milestone record and acceptance criteria
- `docs/getting-started.md`: runnable end-to-end example and Inspector commands
- `docs/declarative-tools.md`: versioned declarative HTTP tool descriptors and their execution guarantees
- `docs/declarative-admin.md`: self-hosted admin API and console for validating, previewing, and publishing descriptors
- `docs/studio.md`: `chainmcp studio` Web Studio — curation, projection testing, telemetry, diagnostics, proposals, and client snippets
- `docs/meta-mcp.md`: `chainmcp agent-server` Meta-MCP tools, `chainmcp diagnostics` telemetry hints, and `chainmcp proposals` HITL approval
- `docs/eject.md`: `chainmcp eject` — turning a curated gateway contract into a standalone server
- `docs/supported-versions.md`: supported version matrix and lifecycle policy
- `docs/migration-and-rollback.md`: upgrade and rollback procedures
- `docs/troubleshooting.md`: error codes, diagnosis, and operational troubleshooting
- `ARCHITECTURE.md`: system design and component boundaries
- `CONFIGURATION.md`: configuration contract
- `DEVELOPMENT.md`: development and testing workflows
- `API_REFERENCE.md`: public interfaces and package contracts
- `SECURITY.md`: threat model and mandatory controls
- `RELEASES.md`: versioning and release process
- `CONTRIBUTING.md`: contribution workflow
- `AGENTS.md`: coding-agent instructions
- `examples/README.md`: runnable examples catalog and Claude Desktop setup

## Project status

ChainMcp is pre-1.0 (currently version `0.11.0`). The release gates recorded in `RELEASES.md` are not yet complete, including long-running and production-traffic validation. Do not treat this repository as a 1.0 release.

The repository contains 16 workspace packages:

- `@chainmcp/core`: in-memory tool registry, linear-time Re2 regex validation, output projection, token budgets, and cached execution.
- `@chainmcp/storage`: unified multi-driver persistence, key-value store, blob payload store, and telemetry buffer with memory, zero-native-addon SQLite WAL, and optional PostgreSQL drivers.
- `@chainmcp/config`: strict Zod configuration loader for `chainmcp.config.yaml` and `gateway.config.yaml`.
- `@chainmcp/compiler`: OpenAPI 3.0/3.1 contract parser, deterministic manifests, and tool lowering.
- `@chainmcp/authoring`: code-first tool authoring facade (`defineTool`) with Zod lowering.
- `@chainmcp/declarative`: versioned declarative HTTP descriptors validated and executed through the bounded executor.
- `@chainmcp/admin`: self-hosted, tenant-scoped admin API and console for validating, previewing, publishing, persisting, restoring, and rolling back descriptors through the dynamic gateway.
- `@chainmcp/auth`: inbound caller authorization, operation scope verification, encrypted secret storage, and OAuth 2.0 client credentials.
- `@chainmcp/executor`: outbound HTTP execution with strict SSRF defense, DNS pinning, private range blocking, and response byte caps.
- `@chainmcp/rate-limit`: quota and concurrency rate limiters with in-memory and Redis backends.
- `@chainmcp/cache-redis`: distributed Redis cache store adapter.
- `@chainmcp/analytics`: structured logging with automatic secret redaction, OpenTelemetry metrics/tracing, and sliding-window aggregation.
- `@chainmcp/json-navigation`: bounded JSON pagination, slicing, and inspection tools for LLMs.
- `@chainmcp/server`: official TypeScript MCP SDK server adapter (stdio and HTTP/SSE).
- `@chainmcp/gateway`: multi-tenant dynamic gateway with atomic contract revisions and rollback.
- `@chainmcp/cli`: developer CLI commands for scaffolding, building, diffing, and serving.

Run `pnpm install` followed by `pnpm check` from the repository root to run formatting, linting, custom ESLint blocking-I/O rules, package builds, type checking, unit tests, resilience tests, and SBOM checks. The same command also runs `pnpm docs:check`, which validates that every documented capability points to a real test file or exported API. Code capabilities must cite an executable test (a `tests/` path or `*.test.*`/`*.spec.*` file); only a `docOnly` entry may cite documentation, for negative claims such as an unimplemented store. Drift fails the command with a non-zero exit code. For this branch, `pnpm check` and `pnpm docs:check` both passed before the previous push; exact command output is in the CI logs.

## CLI commands

```bash
node packages/cli/dist/bin.js init --spec ./openapi.yaml  # Scaffolds project from API spec (or HTTPS URL)
node packages/cli/dist/bin.js init --spec ./openapi.yaml --local-deps /path/to/chain-mcp  # Link unpublished packages from a clone
node packages/cli/dist/bin.js validate                    # Audits schemas, regexes, and URLs
node packages/cli/dist/bin.js build                       # Compiles tools and manifests
node packages/cli/dist/bin.js diff --against baseline.yaml # Detects schema drift and breaking changes
node packages/cli/dist/bin.js serve                       # Starts the local MCP server (stdio by default)
node packages/cli/dist/bin.js serve --transport http --port 3333 # Serves Streamable HTTP / SSE endpoint
node packages/cli/dist/bin.js dev                         # Fast authoring loop; loads dist/tools.js or src/tools.ts
node packages/cli/dist/bin.js gateway serve               # Starts dynamic multi-contract gateway server
node packages/cli/dist/bin.js gateway revisions           # Lists shared gateway revisions and the active one
node packages/cli/dist/bin.js gateway activate --contract <name> --revision <id>   # Activates a shared revision
node packages/cli/dist/bin.js gateway rollback --contract <name> --revision <id>   # Rolls a contract back to an earlier revision
node packages/cli/dist/bin.js gateway disable --contract <name>                  # Disables a contract in the shared registry
node packages/cli/dist/bin.js export --output ./dist-srv --local-deps /path/to/chain-mcp  # Exports a portable standalone server
node packages/cli/dist/bin.js eject --contract petstore --local-deps /path/to/chain-mcp   # Ejects a curated gateway contract to a standalone server
node packages/cli/dist/bin.js doctor                      # Validates config and reports the auth posture
node packages/cli/dist/bin.js config explain              # Prints resolved config with secrets redacted
```

These commands assume a fresh clone (before publishing there is no global
install), so every one is written as `node packages/cli/dist/bin.js <command>`.

> [!NOTE]
> Credential fields in `chainmcp.config.yaml` accept `${VAR}` and
> `${VAR:-default}` references. A missing variable stops startup with
> `SECRET_UNRESOLVED` naming the field and variable, and resolved values are
> never logged. See `CONFIGURATION.md` for the supported fields.

> [!NOTE]
> When authoring TypeScript code-first tools (`src/tools.ts`), `chainmcp dev` automatically loads TypeScript files when executed under `tsx` (e.g. `npx tsx packages/cli/dist/bin.js dev` from a clone) or when precompiled (`chainmcp build` / `tsc`).

## Transports and Inbound Authentication

ChainMcp supports both standard MCP transport protocols:

- **Stdio (`--transport stdio`):** Standard input/output for local desktop clients such as Claude Desktop and Cursor.
- **Streamable HTTP (`--transport http`):** Modern HTTP/SSE server endpoint for containerized and remote deployments. Includes health probes (`/health`), opt-in CORS with an explicit origin allowlist (disabled by default, and non-allowlisted browser origins are rejected), and drain-then-cancel signal teardown (late requests get `503`; in-flight calls drain for up to `server.shutdownTimeoutMs`).

When running over HTTP, configure inbound caller authentication via `chainmcp.config.yaml`:

- **Bearer Tokens:** Static or dynamic token verifiers mapping tokens to tenant ID, principal ID, and scopes.
- **API Keys:** Header-based API key verifiers (e.g. `X-API-Key`).
- **JSON Web Tokens (JWT):** Signed HS256/RS256/ES256 token verification with standard claims (`exp`, `nbf`, `iss`, `aud`) validated via standard crypto without external runtime dependencies.
- Inbound identity is automatically propagated to runtime `ToolContext` and MCP `AuthInfo` for per-call authorization and rate limiting.

## Security

Do not expose an unreviewed instance to untrusted traffic. Read `SECURITY.md` before implementing upstream HTTP execution, remote transports, credentials, or caching.

## License

ChainMcp is licensed under the [Apache License, Version 2.0](LICENSE).
