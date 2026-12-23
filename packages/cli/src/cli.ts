import { parseArgs } from "node:util";
import { stringify as stringifyYaml } from "yaml";

import { buildCommand } from "./commands/build.js";
import { configExplainCommand } from "./commands/config.js";
import { devCommand } from "./commands/dev.js";
import { diffCommand } from "./commands/diff.js";
import { ejectCommand } from "./commands/eject.js";
import { exportCommand } from "./commands/export.js";
import { doctorCommand } from "./commands/doctor.js";
import { adminCommand } from "./commands/admin.js";
import { studioCommand } from "./commands/studio.js";
import { agentServerCommand } from "./commands/agent-server.js";
import { diagnosticsCommand } from "./commands/diagnostics.js";
import { proposalsCommand } from "./commands/proposals.js";
import { gatewayServeCommand } from "./commands/gateway-serve.js";
import { gatewayRevisionCommand } from "./commands/gateway-revisions.js";
import { initCommand } from "./commands/init.js";
import { serveCommand } from "./commands/serve.js";
import { validateCommand } from "./commands/validate.js";
import { getCliVersion } from "./version.js";
import type { CliIo } from "./types.js";

const HELP_TEXT = `
ChainMcp CLI - Turn API contracts into production-ready Model Context Protocol (MCP) servers.

Usage:
  chainmcp <command> [options]

Commands:
  init      Initialize a new ChainMcp project (OpenAPI contract or blank code-first)
  validate  Validate configuration and OpenAPI contract
  build     Compile contract and emit generation manifest
  diff      Compare contract against baseline or previous manifest
  serve     Serve the MCP server over stdio
  gateway   Manage dynamic multi-contract MCP gateway (gateway serve)
  dev       Run local developer authoring loop (stdio)
  export    Export a self-contained, portable generated server project
  eject     Eject a staged gateway contract to a standalone, runnable MCP server package
  config    Inspect resolved configuration (config explain)
  studio    Launch local-first visual Web Studio and admin app
  agent-server Run agent-callable Meta-MCP server (stdio or http) for coding agents
  diagnostics  Analyze telemetry events and surface actionable optimization hints
  proposals Manage Human-in-the-Loop (HITL) agent proposals (list, diff, approve, reject)
  doctor    Validate configuration and report the inbound authentication posture

Options:
  --version, -v   Show CLI version
  --help, -h      Show help information

Command options:
  init:
    --spec <path>        Path to OpenAPI specification (YAML/JSON)
    --blank              Scaffold a blank code-first project without contract
    --output <dir>       Target project directory (default: .)
    --name <name>        Project name
    --base-url <url>     Upstream base URL
    --local-deps <path>  Link @chainmcp/* from a cloned repository (file: deps)
    --workspace-deps     Use workspace:* dependencies (project inside the monorepo)
    --force              Overwrite existing configuration if present

  validate:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract
    --strict             Enforce strict validation mode (default: true)
    --json               Emit validation result as JSON
    --allow-http         Permit plain HTTP for loopback/private hosts
    --require-contract   Require an OpenAPI contract specification

  build:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract
    --out-dir <dir>      Output directory for build artifacts (default: ./dist)
    --check              Verify reproducibility against existing manifest
    --require-contract   Require an OpenAPI contract specification

  diff:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract
    --against <target>   Baseline OpenAPI contract or manifest.json to compare against
    --fail-on <level>    Threshold to exit with error: breaking (default), breaking+potential, none
    --fail-on-breaking   Alias for --fail-on breaking
    --json               Emit contract diff result as JSON

  serve:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract
    --transport <type>   stdio | http (default: stdio, or config server.transport)
    --port <number>      HTTP port when transport is http (default: 3333)
    --host <string>      HTTP host when transport is http (default: 127.0.0.1)
    --path <string>      HTTP base endpoint path (default: /mcp)
    --allow-unauthenticated-http Explicitly allow unauthenticated HTTP on non-loopback hosts
    --base-url <url>     Override upstream base URL
    --tenant <id>        Tenant identifier for context (default: unset)
    --require-contract   Require an OpenAPI contract specification

  dev:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract (if contract-driven)
    --base-url <url>     Override upstream base URL
    --tenant <id>        Tenant identifier for context (default: unset)

  gateway serve:
    --config <path>      Path to gateway.config.yaml (default: ./gateway.config.yaml)
    --transport <type>   stdio | http (default: stdio, or config server.transport)
    --port <number>      HTTP port when transport is http (default: 3333)
    --host <string>      HTTP host when transport is http (default: 127.0.0.1)
    --path <string>      HTTP base endpoint path (default: /mcp)
    --tenant <id>        Tenant identifier for context (default: unset)
    --allow-unauthenticated-http Explicitly allow unauthenticated HTTP on non-loopback hosts

  gateway revisions|activate|rollback|disable:
    --config <path>      Path to gateway.config.yaml with revisionRegistry.enabled
    --tenant <id>        Tenant identifier (defaults to config tenant)
    --contract <name>    Contract name (required for activate, rollback, and disable)
    --revision <id>      Target revision ID (required for activate and rollback)
    --json               Emit revision state as JSON

  export:
    --config <path>      Path to chainmcp.config.yaml
    --spec <path>        Path to OpenAPI contract
    --from-gateway       Eject contract or bundle from dynamic gateway / SQLite storage
    --contract <name>    Contract name to export/eject
    --bundle <id>        With --from-gateway: bundle id to eject
    --revision <id>      Bundle revision id (with --bundle; defaults to active)
    --tenant <id>        Tenant identifier for contract
    --storage-path <dir> Path to storage database file
    --output <dir>       Output directory for generated server (default: ./generated-server)
    --local-deps <path>  Link @chainmcp/* from a cloned repository (file: deps)
    --workspace-deps     Use workspace:* dependencies (project inside the monorepo)
    --force              Overwrite non-empty target directory
    --check              Verify deterministic reproducibility
    --require-contract   Require an OpenAPI contract specification

  eject:
    --config <path>      Path to gateway.config.yaml or chainmcp.config.yaml
    --contract <name>    Contract name to eject (required if multiple contracts exist)
    --bundle <id>        Eject an active or pinned persisted bundle revision
    --revision <id>      Bundle revision id to eject (with --bundle; defaults to active)
    --tenant <id>        Tenant identifier for contract/bundle (default: default)
    --storage-path <dir> Path to storage database file
    --output <dir>       Target project directory (default: ./<contract>-server)
    --local-deps <path>  Link @chainmcp/* from a cloned repository (file: deps)
    --workspace-deps     Use workspace:* dependencies (project inside the monorepo)
    --force              Overwrite non-empty target directory
    --check              Verify deterministic reproducibility
    --transport <type>   stdio | http (default: stdio)

  config explain:
    --config <path>      Path to chainmcp.config.yaml
    --json               Emit redacted configuration as JSON

  studio:
    --config <path>      Path to chainmcp.config.yaml or gateway.config.yaml
    --port <number>      HTTP port for Web Studio (default: 3341)
    --host <string>      HTTP host for Web Studio (default: 127.0.0.1)
    --tenant <id>        Tenant identifier for context
    --token <token>      Admin bearer token (or CHAINMCP_ADMIN_TOKEN)
    --allow-remote       Permit non-loopback HTTP bind
    --json               Emit startup information as JSON

  agent-server:
    --config <path>      Path to gateway.config.yaml or server config
    --transport <type>   stdio | http (default: stdio)
    --port <number>      HTTP port for agent server (default: 3333)
    --host <string>      HTTP host for agent server (default: 127.0.0.1)
    --tenant <id>        Tenant identifier filter
    --token <token>      Admin bearer token
    --require-approval   Require human approval for all agent proposals (default: true)
    --no-require-approval Direct publication mode (bypass approval gate)

  diagnostics:
    --config <path>      Path to configuration file
    --tenant <id>        Tenant identifier filter
    --contract <name>    Contract name filter
    --tool <name>        Tool name filter
    --window <duration>  Time window (e.g. 1h, 24h, 30m, default: 1h)
    --json               Emit diagnostic report as JSON
    --token-bloat-threshold <n>  Minimum tokens/call to flag token bloat

  proposals:
    list                 List pending agent proposals awaiting review
    diff <revisionId>    Inspect diff and estimated token savings for a proposal
    approve <revisionId> Approve and activate a proposal atomically
    reject <revisionId>  Reject a proposal
    --config <path>      Path to configuration file
    --tenant <id>        Tenant identifier filter
    --contract <name>    Contract name filter
    --comment <text>     Operator approval comment
    --reason <text>      Operator rejection reason
    --json               Emit output as JSON

  doctor:
    --config <path>      Path to chainmcp.config.yaml
    --json               Emit check results as JSON
`;

function asString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asBoolean(val: unknown): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

export async function runCli(args: string[], io?: CliIo): Promise<number> {
  const log = io?.stdout ?? console.log;
  const errLog = io?.stderr ?? console.error;

  const { values, positionals } = parseArgs({
    args,
    options: {
      version: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
      spec: { type: "string" },
      against: { type: "string" },
      config: { type: "string" },
      "fail-on": { type: "string" },
      "fail-on-breaking": { type: "boolean", default: false },
      output: { type: "string" },
      name: { type: "string" },
      "base-url": { type: "string" },
      "out-dir": { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
      path: { type: "string" },
      tenant: { type: "string" },
      blank: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      strict: { type: "boolean", default: true },
      check: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "allow-http": { type: "boolean", default: false },
      transport: { type: "string" },
      token: { type: "string" },
      "allow-remote": { type: "boolean", default: false },
      "allow-unauthenticated-http": { type: "boolean", default: false },
      "require-contract": { type: "boolean", default: false },
      "local-deps": { type: "string" },
      "workspace-deps": { type: "boolean", default: false },
      "from-gateway": { type: "boolean", default: false },
      contract: { type: "string" },
      "storage-path": { type: "string" },
      window: { type: "string" },
      tool: { type: "string" },
      "token-bloat-threshold": { type: "string" },
      "require-approval": { type: "boolean" },
      "no-require-approval": { type: "boolean" },
      comment: { type: "string" },
      reason: { type: "string" },
      revision: { type: "string" },
    },
    allowPositionals: true,
    strict: false,
  });

  if (values.version) {
    log(`chainmcp v${await getCliVersion()}`);
    return 0;
  }

  const command = positionals[0];
  if (!command || values.help) {
    log(HELP_TEXT.trim());
    return 0;
  }

  switch (command) {
    case "init": {
      const result = await initCommand({
        ...(asString(values.spec) !== undefined
          ? { spec: asString(values.spec) }
          : {}),
        ...(asString(values.output) !== undefined
          ? { output: asString(values.output) }
          : {}),
        ...(asString(values.name) !== undefined
          ? { name: asString(values.name) }
          : {}),
        ...(asString(values["base-url"]) !== undefined
          ? { baseUrl: asString(values["base-url"]) }
          : {}),
        ...(asBoolean(values["allow-http"]) !== undefined
          ? { allowHttp: asBoolean(values["allow-http"]) }
          : {}),
        ...(asString(values.transport) !== undefined
          ? { transport: asString(values.transport) as "stdio" | "http" }
          : {}),
        ...(asBoolean(values.blank) !== undefined
          ? { blank: asBoolean(values.blank) }
          : {}),
        ...(asBoolean(values.force) !== undefined
          ? { force: asBoolean(values.force) }
          : {}),
        ...(asString(values["local-deps"]) !== undefined
          ? { localDeps: asString(values["local-deps"]) }
          : {}),
        ...(values["workspace-deps"] === true
          ? { workspaceDependencies: true }
          : {}),
      });

      if (!result.ok) {
        errLog(`Error: ${result.error ?? "Failed to initialize project."}`);
        return 1;
      }

      log(
        `Initialized ChainMcp project '${result.projectName}' in ${result.projectDir}`,
      );
      if (result.specPath) {
        log(
          `Contract: ${result.specPath} (${result.toolCount} tools compiled)`,
        );
      } else {
        log(
          `Blank code-first project initialized with example tool in src/tools.ts (${result.toolCount} tool defined)`,
        );
      }
      log(`Config: ${result.configPath}`);
      return 0;
    }

    case "validate": {
      const result = await validateCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.spec) !== undefined
          ? { spec: asString(values.spec) }
          : {}),
        ...(asBoolean(values.strict) !== undefined
          ? { strict: asBoolean(values.strict) }
          : {}),
        ...(asBoolean(values["allow-http"]) !== undefined
          ? { allowHttp: asBoolean(values["allow-http"]) }
          : {}),
        ...(asBoolean(values["require-contract"]) !== undefined
          ? { requireContract: asBoolean(values["require-contract"]) }
          : {}),
      });

      if (values.json) {
        log(JSON.stringify(result, null, 2));
        return result.ok ? 0 : 1;
      }

      for (const diag of result.diagnostics) {
        const prefix = diag.severity === "error" ? "ERROR" : "WARN";
        const loc = diag.location ? ` at ${diag.location}` : "";
        const formatted = `[${prefix}] [${diag.code}] ${diag.message}${loc}`;
        if (diag.severity === "error") {
          errLog(formatted);
        } else {
          log(formatted);
        }
      }

      if (!result.ok) {
        errLog(`Validation failed.`);
        return 1;
      }

      log(`Validation passed:`);
      if (result.contractKind === "code-first") {
        log(`Project mode: code-first`);
        if (result.entrypointPath) {
          log(`Entrypoint: ${result.entrypointPath}`);
        }
      } else {
        log(`Contract revision: ${result.contractRevision}`);
      }
      log(`Tools: ${result.toolCount}`);
      if (result.toolsetHash) {
        log(`Toolset hash: ${result.toolsetHash}`);
      }
      if (result.resolvedSource) {
        log(`Resolved source: ${result.resolvedSource}`);
      }
      if (result.specBytes !== undefined) {
        log(`Spec size: ${result.specBytes} bytes`);
      }
      return 0;
    }

    case "build": {
      const result = await buildCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.spec) !== undefined
          ? { spec: asString(values.spec) }
          : {}),
        ...(asString(values["out-dir"]) !== undefined
          ? { outDir: asString(values["out-dir"]) }
          : {}),
        ...(asBoolean(values.strict) !== undefined
          ? { strict: asBoolean(values.strict) }
          : {}),
        ...(asBoolean(values.check) !== undefined
          ? { check: asBoolean(values.check) }
          : {}),
        ...(asBoolean(values["allow-http"]) !== undefined
          ? { allowHttp: asBoolean(values["allow-http"]) }
          : {}),
        ...(asBoolean(values["require-contract"]) !== undefined
          ? { requireContract: asBoolean(values["require-contract"]) }
          : {}),
      });

      if (!result.ok) {
        errLog(`Build failed: ${result.error ?? "Unknown error"}`);
        return 1;
      }

      log(`Build succeeded:`);
      log(`Output directory: ${result.outDir}`);
      log(`Manifest: ${result.manifestPath}`);
      if (result.manifest.contractRevision) {
        log(`Contract revision: ${result.manifest.contractRevision}`);
      } else {
        log(`Project mode: code-first`);
      }
      log(`Tools: ${result.toolCount}`);
      if (result.verifiedReproducible) {
        log(`Reproducibility: verified (matches existing manifest)`);
      }
      return 0;
    }

    case "diff": {
      const failOnRaw = asString(values["fail-on"]);
      const failOnBreaking = asBoolean(values["fail-on-breaking"]);
      let failOn: "breaking" | "breaking+potential" | "none" = "breaking";

      if (failOnRaw) {
        if (
          failOnRaw === "breaking" ||
          failOnRaw === "breaking+potential" ||
          failOnRaw === "none"
        ) {
          failOn = failOnRaw;
        } else {
          errLog(
            `Invalid --fail-on value '${failOnRaw}'. Must be 'breaking', 'breaking+potential', or 'none'.`,
          );
          return 1;
        }
      } else if (failOnBreaking) {
        failOn = "breaking";
      }

      const result = await diffCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.spec) !== undefined
          ? { spec: asString(values.spec) }
          : {}),
        ...(asString(values.against) !== undefined
          ? { against: asString(values.against) }
          : {}),
        ...(asBoolean(values["allow-http"]) !== undefined
          ? { allowHttp: asBoolean(values["allow-http"]) }
          : {}),
        failOn,
        failOnBreaking,
        json: asBoolean(values.json),
      });

      if (!result.ok) {
        errLog(`Diff error: ${result.error ?? "Failed to diff contracts"}`);
        return 1;
      }

      let fail = false;
      if (failOn === "breaking") {
        fail = result.hasBreakingChanges;
      } else if (failOn === "breaking+potential") {
        fail =
          result.hasBreakingChanges || result.hasPotentiallyBreakingChanges;
      } else if (failOn === "none") {
        fail = false;
      }

      if (values.json) {
        log(JSON.stringify(result, null, 2));
        return fail ? 1 : 0;
      }

      if (!result.hasChanges) {
        log(
          `No schema changes detected. Toolset is identical (hash: ${result.toolsetHash}).`,
        );
        return 0;
      }

      log(`Contract diff detected:`);
      log(`Contract revision: ${result.contractRevision}`);
      log(`Toolset hash: ${result.toolsetHash}`);
      log(
        `Summary: ${result.summary.breaking} breaking, ${result.summary.potentiallyBreaking} potentially-breaking, ${result.summary.nonBreaking} non-breaking`,
      );

      if (result.addedTools.length > 0) {
        log(`\n  Added tools (${result.addedTools.length}):`);
        for (const t of result.addedTools) {
          log(`    + ${t}`);
        }
      }
      if (result.removedTools.length > 0) {
        log(`\n  Removed tools (BREAKING) (${result.removedTools.length}):`);
        for (const t of result.removedTools) {
          log(`    - ${t}`);
        }
      }
      if (result.changedTools.length > 0) {
        log(`\n  Modified tools (${result.changedTools.length}):`);
        for (const t of result.changedTools) {
          log(`    ~ ${t}`);
        }
      }

      if (result.breaking.length > 0) {
        log(`\n  Breaking changes (${result.breaking.length}):`);
        for (const c of result.breaking) {
          log(`    ! [${c.code}] ${c.message}`);
        }
      }

      if (result.potentiallyBreaking.length > 0) {
        log(
          `\n  Potentially breaking changes (${result.potentiallyBreaking.length}):`,
        );
        for (const c of result.potentiallyBreaking) {
          log(`    ? [${c.code}] ${c.message}`);
        }
      }

      if (result.nonBreaking.length > 0) {
        log(`\n  Non-breaking changes (${result.nonBreaking.length}):`);
        for (const c of result.nonBreaking) {
          log(`    + [${c.code}] ${c.message}`);
        }
      }

      if (fail) {
        errLog(
          `\nDiff failed: contract changes exceed allowed threshold (--fail-on ${failOn}).`,
        );
        return 1;
      }
      return 0;
    }

    case "serve": {
      try {
        const portStr = asString(values.port);
        const parsedPort =
          portStr !== undefined ? Number.parseInt(portStr, 10) : undefined;
        const transport = asString(values.transport) as
          "stdio" | "http" | undefined;

        const result = await serveCommand({
          ...(asString(values.config) !== undefined
            ? { config: asString(values.config) }
            : {}),
          ...(asString(values.spec) !== undefined
            ? { spec: asString(values.spec) }
            : {}),
          ...(transport !== undefined ? { transport } : {}),
          ...(parsedPort !== undefined && !Number.isNaN(parsedPort)
            ? { port: parsedPort }
            : {}),
          ...(asString(values.host) !== undefined
            ? { host: asString(values.host) }
            : {}),
          ...(asString(values.path) !== undefined
            ? { path: asString(values.path) }
            : {}),
          ...(asBoolean(values["allow-http"]) !== undefined
            ? { allowHttp: asBoolean(values["allow-http"]) }
            : {}),
          ...(asBoolean(values["allow-unauthenticated-http"]) !== undefined
            ? {
                allowUnauthenticatedHttp: asBoolean(
                  values["allow-unauthenticated-http"],
                ),
              }
            : {}),
          ...(asString(values["base-url"]) !== undefined
            ? { baseUrl: asString(values["base-url"]) }
            : {}),
          ...(asString(values.tenant) !== undefined
            ? { tenantId: asString(values.tenant) }
            : {}),
          ...(asBoolean(values["require-contract"]) !== undefined
            ? { requireContract: asBoolean(values["require-contract"]) }
            : {}),
          ...(io?.stdin !== undefined ? { stdin: io.stdin } : {}),
          ...(io?.stdoutStream !== undefined
            ? { stdout: io.stdoutStream }
            : {}),
        });

        if (result.url) {
          log(
            `Serving MCP server '${result.serverName}' over HTTP at ${result.url.toString()} (${result.toolCount} tools registered)...`,
          );
        } else {
          log(
            `Serving MCP server '${result.serverName}' over stdio (${result.toolCount} tools registered)...`,
          );
        }
        await result.closed;
        return 0;
      } catch (err) {
        errLog(
          `Server error: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 1;
      }
    }

    case "dev": {
      try {
        const result = await devCommand({
          ...(asString(values.config) !== undefined
            ? { config: asString(values.config) }
            : {}),
          ...(asString(values.spec) !== undefined
            ? { spec: asString(values.spec) }
            : {}),
          ...(asBoolean(values["allow-http"]) !== undefined
            ? { allowHttp: asBoolean(values["allow-http"]) }
            : {}),
          ...(asString(values["base-url"]) !== undefined
            ? { baseUrl: asString(values["base-url"]) }
            : {}),
          ...(asString(values.tenant) !== undefined
            ? { tenantId: asString(values.tenant) }
            : {}),
          ...(io?.stdin !== undefined ? { stdin: io.stdin } : {}),
          ...(io?.stdoutStream !== undefined
            ? { stdout: io.stdoutStream }
            : {}),
        });

        log(
          `Serving development MCP server '${result.serverName}' over stdio (${result.toolCount} tools registered)...`,
        );
        await result.closed;
        return 0;
      } catch (err) {
        errLog(
          `Dev server error: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 1;
      }
    }

    case "gateway": {
      const subCommand = positionals[1];
      if (subCommand === "serve") {
        try {
          const result = await gatewayServeCommand({
            ...(asString(values.config) !== undefined
              ? { config: asString(values.config) }
              : {}),
            ...(asString(values.transport) !== undefined
              ? {
                  transport: asString(values.transport) as "stdio" | "http",
                }
              : {}),
            ...(asString(values.port) !== undefined
              ? { port: Number.parseInt(asString(values.port)!, 10) }
              : {}),
            ...(asString(values.host) !== undefined
              ? { host: asString(values.host) }
              : {}),
            ...(asString(values.path) !== undefined
              ? { path: asString(values.path) }
              : {}),
            ...(asString(values.tenant) !== undefined
              ? { tenantId: asString(values.tenant) }
              : {}),
            ...(asBoolean(values["allow-unauthenticated-http"]) !== undefined
              ? {
                  allowUnauthenticatedHttp: asBoolean(
                    values["allow-unauthenticated-http"],
                  ),
                }
              : {}),
            ...(io?.stdin !== undefined ? { stdin: io.stdin } : {}),
            ...(io?.stdoutStream !== undefined
              ? { stdout: io.stdoutStream }
              : {}),
          });

          if (result.url) {
            log(
              `Serving dynamic gateway '${result.serverName}' over Streamable HTTP at ${result.url.toString()} (${result.contractCount} contracts, ${result.totalToolCount} tools loaded)...`,
            );
          } else {
            log(
              `Serving dynamic gateway '${result.serverName}' over stdio (${result.contractCount} contracts, ${result.totalToolCount} tools loaded)...`,
            );
          }
          await result.closed;
          return 0;
        } catch (err) {
          errLog(
            `Gateway serve error: ${err instanceof Error ? err.message : String(err)}`,
          );
          return 1;
        }
      }

      if (
        subCommand === "revisions" ||
        subCommand === "activate" ||
        subCommand === "rollback" ||
        subCommand === "disable"
      ) {
        const result = await gatewayRevisionCommand({
          action: subCommand === "revisions" ? "list" : subCommand,
          ...(asString(values.config) !== undefined
            ? { config: asString(values.config) }
            : {}),
          ...(asString(values.tenant) !== undefined
            ? { tenantId: asString(values.tenant) }
            : {}),
          ...(asString(values.contract) !== undefined
            ? { contract: asString(values.contract) }
            : {}),
          ...(asString(values.revision) !== undefined
            ? { revisionId: asString(values.revision) }
            : {}),
          json: values.json === true,
          ...(io !== undefined ? { io } : {}),
        });
        return result.ok ? 0 : 1;
      }

      errLog(
        `Unknown gateway subcommand: '${subCommand}'. Expected 'chainmcp gateway serve', 'chainmcp gateway revisions', 'chainmcp gateway activate', 'chainmcp gateway rollback', or 'chainmcp gateway disable'.`,
      );
      return 1;
    }

    case "export": {
      const result = await exportCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.spec) !== undefined
          ? { spec: asString(values.spec) }
          : {}),
        ...(asBoolean(values["allow-http"]) !== undefined
          ? { allowHttp: asBoolean(values["allow-http"]) }
          : {}),
        ...(asString(values.output) !== undefined
          ? { output: asString(values.output) }
          : {}),
        ...(asBoolean(values.force) !== undefined
          ? { force: asBoolean(values.force) }
          : {}),
        ...(asBoolean(values.check) !== undefined
          ? { check: asBoolean(values.check) }
          : {}),
        ...(asBoolean(values["require-contract"]) !== undefined
          ? { requireContract: asBoolean(values["require-contract"]) }
          : {}),
        ...(asString(values["local-deps"]) !== undefined
          ? { localDeps: asString(values["local-deps"]) }
          : {}),
        ...(values["workspace-deps"] === true
          ? { workspaceDependencies: true }
          : {}),
        ...(asBoolean(values["from-gateway"]) !== undefined
          ? { fromGateway: asBoolean(values["from-gateway"]) }
          : {}),
        ...(asString(values.contract) !== undefined
          ? { contract: asString(values.contract) }
          : {}),
        ...(asString(values.bundle) !== undefined
          ? { bundle: asString(values.bundle) }
          : {}),
        ...(asString(values.revision) !== undefined
          ? { revision: asString(values.revision) }
          : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values["storage-path"]) !== undefined
          ? { storagePath: asString(values["storage-path"]) }
          : {}),
        ...(asString(values.transport) !== undefined
          ? {
              transport: asString(values.transport) as "stdio" | "http",
            }
          : {}),
      });

      if (!result.ok) {
        errLog(`Export failed: ${result.error ?? "Unknown error"}`);
        return 1;
      }

      log(`Export succeeded:`);
      log(`Exported project to: ${result.outputDir}`);
      log(`Files written: ${result.filesWritten.length}`);
      if (result.manifest.contractRevision) {
        log(`Contract revision: ${result.manifest.contractRevision}`);
      } else {
        log(`Project mode: code-first`);
      }
      log(`Tools compiled: ${result.manifest.toolCount}`);
      if (result.verifiedReproducible) {
        log(`Reproducibility: verified`);
      }
      return 0;
    }

    case "eject": {
      const result = await ejectCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.contract) !== undefined
          ? { contract: asString(values.contract) }
          : {}),
        ...(asString(values.bundle) !== undefined
          ? { bundle: asString(values.bundle) }
          : {}),
        ...(asString(values.revision) !== undefined
          ? { revision: asString(values.revision) }
          : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values["storage-path"]) !== undefined
          ? { storagePath: asString(values["storage-path"]) }
          : {}),
        ...(asString(values.output) !== undefined
          ? { output: asString(values.output) }
          : {}),
        ...(asBoolean(values.force) !== undefined
          ? { force: asBoolean(values.force) }
          : {}),
        ...(asBoolean(values.check) !== undefined
          ? { check: asBoolean(values.check) }
          : {}),
        ...(asString(values["local-deps"]) !== undefined
          ? { localDeps: asString(values["local-deps"]) }
          : {}),
        ...(values["workspace-deps"] === true
          ? { workspaceDependencies: true }
          : {}),
        ...(asString(values.transport) !== undefined
          ? {
              transport: asString(values.transport) as "stdio" | "http",
            }
          : {}),
      });

      if (!result.ok) {
        errLog(`Eject failed: ${result.error ?? "Unknown error"}`);
        return 1;
      }

      log(`Eject succeeded:`);
      log(`Ejected contract '${result.contractName}' to: ${result.outputDir}`);
      log(`Files written: ${result.filesWritten.length}`);
      if (result.manifest.contractRevision) {
        log(`Contract revision: ${result.manifest.contractRevision}`);
      }
      log(`Tools compiled: ${result.manifest.toolCount}`);
      if (result.verifiedReproducible) {
        log(`Reproducibility: verified`);
      }
      return 0;
    }

    case "admin": {
      const result = await adminCommand({
        ...(asString(values.host) !== undefined
          ? { host: asString(values.host) }
          : {}),
        ...(values.port !== undefined ? { port: Number(values.port) } : {}),
      });
      if (values.json) log(JSON.stringify(result, null, 2));
      else
        log(
          result.ok
            ? `Admin console: ${result.url}`
            : `Admin error: ${result.error}`,
        );
      return result.ok ? 0 : 1;
    }

    case "studio": {
      const result = await studioCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.host) !== undefined
          ? { host: asString(values.host) }
          : {}),
        ...(values.port !== undefined ? { port: Number(values.port) } : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values.token) !== undefined
          ? { token: asString(values.token) }
          : {}),
        ...(asBoolean(values["allow-remote"]) !== undefined
          ? { allowRemote: asBoolean(values["allow-remote"]) }
          : {}),
        ...(asBoolean(values.json) !== undefined
          ? { json: asBoolean(values.json) }
          : {}),
      });

      if (!result.ok) {
        errLog(
          `Studio error: ${result.error ?? "Failed to start ChainMcp Studio."}`,
        );
        return 1;
      }

      if (values.json) {
        log(
          JSON.stringify(
            {
              ok: true,
              url: result.url,
              host: result.host,
              port: result.port,
              storeKind: result.storeKind,
              storageDriver: result.storageDriver,
              storagePath: result.storagePath,
              contractCount: result.contractCount,
              token: result.token ? "[REDACTED]" : undefined,
            },
            null,
            2,
          ),
        );
        return 0;
      }

      log(
        `
┌─────────────────────────────────────────────────────────────┐
│  ChainMcp Web Studio                                        │
│                                                             │
│  Console:   ${(result.url ?? "").padEnd(46)} │
│  Host:      ${((result.host ?? "") + " (loopback-only)").padEnd(46)} │
│  Storage:   ${((result.storageDriver ?? "memory") + (result.storagePath ? " (" + result.storagePath + ")" : "")).padEnd(46)} │
│  Security:  Host / Origin protected, strict CSP             │
│  Auth:      Bearer token required                           │
│  Token:     ${(result.token ?? "").padEnd(46)} │
└─────────────────────────────────────────────────────────────┘
      `.trim(),
      );

      if (result.closed) {
        await result.closed;
      }
      return 0;
    }

    case "agent-server": {
      const transport =
        asString(values.transport) === "http" ||
        asString(values.transport) === "stdio"
          ? (asString(values.transport) as "stdio" | "http")
          : undefined;

      const requireApproval =
        values["no-require-approval"] === true
          ? false
          : values["require-approval"] !== undefined
            ? asBoolean(values["require-approval"])
            : true;

      const result = await agentServerCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(transport !== undefined ? { transport } : {}),
        ...(asString(values.host) !== undefined
          ? { host: asString(values.host) }
          : {}),
        ...(values.port !== undefined ? { port: Number(values.port) } : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values.token) !== undefined
          ? { token: asString(values.token) }
          : {}),
        requireApproval,
      });

      if (!result.ok) {
        errLog(
          `Agent server error: ${result.error ?? "Failed to start agent server"}`,
        );
        return 1;
      }

      if (result.url) {
        log(`Agent server listening at: ${result.url}`);
      } else {
        log(
          `Agent server running on stdio (${result.toolCount} meta tools registered, requireApproval=${requireApproval})`,
        );
      }

      await result.closed;
      return 0;
    }

    case "proposals": {
      const subAction = positionals[1];
      let action: "list" | "diff" | "approve" | "reject" = "list";
      let revisionId: string | undefined;

      if (
        subAction === "diff" ||
        subAction === "approve" ||
        subAction === "reject" ||
        subAction === "list"
      ) {
        action = subAction;
        revisionId = positionals[2];
      } else if (subAction) {
        if (subAction.startsWith("dset_")) {
          action = "diff";
          revisionId = subAction;
        }
      }

      const result = await proposalsCommand({
        action,
        revisionId,
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values.contract) !== undefined
          ? { contract: asString(values.contract) }
          : {}),
        ...(asString(values.comment) !== undefined
          ? { comment: asString(values.comment) }
          : {}),
        ...(asString(values.reason) !== undefined
          ? { reason: asString(values.reason) }
          : {}),
        ...(asBoolean(values.json) !== undefined
          ? { json: asBoolean(values.json) }
          : {}),
        io,
      });
      return result.ok ? 0 : 1;
    }

    case "diagnostics": {
      const result = await diagnosticsCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
        ...(asString(values.tenant) !== undefined
          ? { tenant: asString(values.tenant) }
          : {}),
        ...(asString(values.contract) !== undefined
          ? { contract: asString(values.contract) }
          : {}),
        ...(asString(values.tool) !== undefined
          ? { tool: asString(values.tool) }
          : {}),
        ...(asString(values.window) !== undefined
          ? { window: asString(values.window) }
          : {}),
        ...(asBoolean(values.json) !== undefined
          ? { json: asBoolean(values.json) }
          : {}),
        ...(values["token-bloat-threshold"] !== undefined
          ? {
              tokenBloatThreshold: Number(values["token-bloat-threshold"]),
            }
          : {}),
        io,
      });
      return result.ok ? 0 : 1;
    }

    case "doctor": {
      const result = await doctorCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
      });
      if (values.json) {
        log(JSON.stringify(result, null, 2));
        return result.ok ? 0 : 1;
      }
      for (const check of result.checks) {
        log(
          `${check.ok ? "OK" : "FAIL"} ${check.name}${check.detail ? `: ${check.detail}` : ""}`,
        );
      }
      return result.ok ? 0 : 1;
    }

    case "config": {
      const subCommand = positionals[1];
      if (subCommand !== "explain") {
        errLog(
          `Unknown config subcommand: '${subCommand ?? ""}'. Expected 'chainmcp config explain'.`,
        );
        return 1;
      }

      const result = await configExplainCommand({
        ...(asString(values.config) !== undefined
          ? { config: asString(values.config) }
          : {}),
      });

      if (!result.ok) {
        errLog(`Config error: ${result.error ?? "Failed to explain config."}`);
        return 1;
      }

      const secretSources = result.secretSources ?? [];

      if (values.json) {
        log(
          JSON.stringify(
            {
              configPath: result.configPath,
              config: result.config,
              secretSources,
            },
            null,
            2,
          ),
        );
        return 0;
      }

      log(
        `# Resolved configuration (secrets redacted): ${result.configPath ?? ""}`.trimEnd(),
      );
      if (secretSources.length === 0) {
        log("# Secrets: none configured");
      } else {
        log("# Secrets:");
        for (const source of secretSources) {
          if (source.literal) {
            log(`#   ${source.field}: literal value in config file (redacted)`);
            continue;
          }
          const references = source.variables
            .map((name) => `\${${name}}`)
            .join(", ");
          const fallback = source.usesDefault ? " (default allowed)" : "";
          log(`#   ${source.field}: ${references}${fallback}`);
        }
      }
      log(stringifyYaml(result.config).trimEnd());
      return 0;
    }

    default: {
      errLog(
        `Unknown command: '${command}'. Run 'chainmcp --help' for available commands.`,
      );
      return 1;
    }
  }
}
