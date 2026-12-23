import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { compileOpenApi } from "@chainmcp/compiler";
import {
  buildExecutorOptions,
  buildRuntimeOptions,
  createNavigationLimitsFromConfig,
  createStorageDriverFromConfig,
  loadHandleRegistryOptionsFromConfig,
  loadTokenizerFromConfig,
  logRateLimiterStartup,
  parseConfig,
  type ChainMcpConfig,
  type RedisRateLimitClient,
} from "@chainmcp/config";
import { InMemoryToolRuntime, type ToolDefinition } from "@chainmcp/core";
import { createUpstreamExecutor } from "@chainmcp/executor";
import { createJsonNavigationTools } from "@chainmcp/json-navigation";
import { serveStdio } from "@chainmcp/server";

import { findConfigPath, loadServerConfigFile } from "../config-loader.js";
import { loadSpec } from "../spec-loader.js";
import type { DevOptions, DevResult } from "../types.js";

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function devCommand(options: DevOptions): Promise<DevResult> {
  const cwd = options.cwd ?? process.cwd();

  // 1. Locate and parse configuration if present
  const configPath = await findConfigPath({
    explicit: options.config,
    cwd,
  });

  let config: ChainMcpConfig;
  if (configPath && (await fileExists(configPath))) {
    config = (await loadServerConfigFile(configPath)).config;
  } else {
    config = parseConfig({
      version: 1,
      name: "chainmcp-dev-server",
      security: {
        allowedUpstreamHosts: ["api.example.com"],
      },
    });
  }

  const tokenizer = await loadTokenizerFromConfig(config.tokenMetrics, {
    baseDir: configPath ? dirname(configPath) : cwd,
  });
  const runtimeOptions = buildRuntimeOptions(
    config,
    tokenizer !== undefined ? { tokenizer } : {},
  );
  const runtime = new InMemoryToolRuntime(runtimeOptions);
  await logRateLimiterStartup(config.rateLimit, {
    logger: runtimeOptions.logger,
    client: (
      runtimeOptions.rateLimiter as
        { client?: RedisRateLimitClient } | undefined
    )?.client,
  });

  // 2. Register tools provided directly (for programmatic invocation and testing)
  if (options.tools && options.tools.length > 0) {
    for (const tool of options.tools) {
      runtime.register(tool);
    }
  }

  // 3. Compile and register OpenAPI operations if contract is configured or provided
  const configDir = configPath ? dirname(configPath) : cwd;
  const rawSpec = options.spec ?? config.contract?.source;
  let specContent: string | undefined;

  if (rawSpec) {
    try {
      const loaded = await loadSpec({
        source: rawSpec,
        cwd: options.spec ? cwd : configDir,
        allowHttp: options.allowHttp ?? config.security.allowInsecureHttp,
      });
      specContent = loaded.content;
    } catch {
      // Ignored; handled below if undefined
    }
  }

  if (specContent) {
    const compiled = compileOpenApi(specContent, {
      strict: config.contract?.strict ?? false,
    });
    if (compiled.ok) {
      const baseUrl =
        options.baseUrl ??
        config.contract?.baseUrl ??
        (config.security.allowedUpstreamHosts[0]
          ? `https://${config.security.allowedUpstreamHosts[0]}`
          : undefined);

      if (baseUrl) {
        const executorOptions = buildExecutorOptions(config, {
          baseUrl,
          contractRevision: compiled.contractRevision,
        });
        const executor = createUpstreamExecutor(executorOptions);
        for (const tool of executor.createTools(compiled.tools)) {
          runtime.register(tool);
        }
      }
    }
  }

  // 4. Discover and register code-first tools if present on disk
  const candidateToolModules = [
    resolve(cwd, "dist/tools.js"),
    resolve(cwd, "src/tools.js"),
    resolve(cwd, "tools.js"),
    resolve(cwd, "src/tools.ts"),
    resolve(cwd, "tools.ts"),
  ];

  for (const modulePath of candidateToolModules) {
    if (await fileExists(modulePath)) {
      try {
        const imported = (await import(pathToFileURL(modulePath).href)) as {
          tools?: readonly ToolDefinition[];
          default?:
            | readonly ToolDefinition[]
            | { getTools?(): readonly ToolDefinition[] };
        };
        const toolsToRegister: readonly ToolDefinition[] = Array.isArray(
          imported.tools,
        )
          ? imported.tools
          : Array.isArray(imported.default)
            ? imported.default
            : [];
        for (const tool of toolsToRegister) {
          runtime.register(tool);
        }
        break;
      } catch (err) {
        if (modulePath.endsWith(".ts")) {
          console.warn(
            `Warning: Found TypeScript tools at ${modulePath}, but failed to load it directly. ` +
              `Run with tsx ('npx tsx @chainmcp/cli dev') or compile first ('chainmcp build' or 'tsc'). ` +
              `Underlying error: ${err instanceof Error ? err.message : String(err)}`,
          );
        } else {
          console.warn(
            `Warning: Could not load tools from ${modulePath}:`,
            err,
          );
        }
      }
    }
  }

  // 5. Register JSON navigation tools if enabled
  if (config.jsonNavigation.enabled) {
    const limits = createNavigationLimitsFromConfig(config.jsonNavigation);
    const storageDriver = createStorageDriverFromConfig(config.storage);
    if (storageDriver) {
      await storageDriver.init();
    }
    const handles = await loadHandleRegistryOptionsFromConfig(
      config.jsonNavigation,
      storageDriver,
    );
    const navTools = createJsonNavigationTools(limits, handles);
    for (const navTool of navTools) {
      runtime.register(navTool);
    }
  }

  const listedTools = runtime.listTools();
  const toolNames = listedTools.map((t) => t.name);

  // 6. Serve over stdio
  const serverOptions = {
    name: config.name,
    version: "0.1.0",
    maxResponseBytes: config.server.maxResponseBytes,
    toolsPageSize: config.server.toolsPageSize,
    createContext: () => {
      const explicitTenant = options.tenantId ?? config.tenant;
      return {
        requestId: randomUUID(),
        tenantId: explicitTenant ?? "",
        principal: { id: "mcp-caller", scopes: [] },
      };
    },
  };

  const serverHandle = await serveStdio(runtime, serverOptions, {
    ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(options.stdout !== undefined ? { stdout: options.stdout } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });

  return {
    ok: true,
    serverName: config.name,
    toolCount: listedTools.length,
    toolNames,
    close: serverHandle.close,
    closed: serverHandle.closed,
  };
}
