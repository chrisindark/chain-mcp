import { createHash } from "node:crypto";
import {
  type Authorizer,
  InMemoryToolRuntime,
  RuntimeError,
  type ToolContext,
  type ToolContextFactory,
  type ToolDefinition,
  type ToolRuntime,
  type ToolSource,
} from "@chainmcp/core";
import { OperationScopeAuthorizer } from "@chainmcp/auth";
import { compileOpenApi } from "@chainmcp/compiler";
import {
  createUpstreamExecutor,
  normalizeAllowedHost,
} from "@chainmcp/executor";
import { ContractRegistry } from "./registry.js";
import { resolveBundleSelection } from "./bundles.js";
import {
  type ContractDestinationPolicy,
  type ContractRevision,
  type DynamicGatewayOptions,
  GatewayError,
  type GatewayAuditEvent,
  type PublishBundleOptions,
  type PublishContractOptions,
  type PublishProxyContractOptions,
  type RevisionIdStrategy,
  type RevisionStore,
  type RevisionSyncOutcome,
  type RevisionSyncResult,
  type StoredContractRevision,
  type ToolSummary,
} from "./types.js";
import { McpProxyAdapter } from "./proxy.js";

/** Simple asynchronous mutex ensuring atomic sequential revision updates. */
class AsyncMutex {
  private queue = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const res = this.queue.then(() => fn());
    this.queue = res.then(
      () => {},
      () => {},
    );
    return res;
  }
}

export class DynamicGateway implements ToolRuntime {
  public readonly tenantMode = "multi-tenant" as const;
  private readonly registry: ContractRegistry;
  private readonly options: DynamicGatewayOptions;
  private readonly mutex = new AsyncMutex();
  private readonly toolChangeListeners = new Set<() => void | Promise<void>>();
  private readonly managedProxyAdapters = new Map<string, McpProxyAdapter>();
  private readonly revisionIds: RevisionIdStrategy;
  private readonly revisionStore: RevisionStore | undefined;
  private revisionSyncTimer: ReturnType<typeof setInterval> | undefined;
  private activeRuntime: InMemoryToolRuntime;

  constructor(options: DynamicGatewayOptions = {}) {
    this.options = options;
    this.revisionIds = options.revisionIds ?? "process";
    this.registry = new ContractRegistry(
      options.revisionIds !== undefined
        ? { revisionIds: options.revisionIds }
        : {},
    );
    this.revisionStore = options.revisionStore;
    this.activeRuntime = this.buildEmptyRuntime();
    if (options.onToolsChanged) {
      this.toolChangeListeners.add(options.onToolsChanged);
    }

    if (this.revisionStore) {
      // A shared store is only meaningful when every replica derives the same
      // revision ID for the same content; process IDs are unique per boot.
      if (this.revisionIds !== "content") {
        throw new GatewayError(
          "REVISION_STORE_INVALID",
          'A shared revision store requires revisionIds: "content" so replicas derive the same revision IDs for identical content.',
        );
      }

      const interval = options.revisionSyncIntervalMs ?? 0;
      if (!Number.isFinite(interval) || interval < 0) {
        throw new GatewayError(
          "REVISION_STORE_INVALID",
          "revisionSyncIntervalMs must be a non-negative finite number",
        );
      }
      if (interval > 0) {
        this.revisionSyncTimer = setInterval(() => {
          void this.syncRevisions().catch((error: unknown) => {
            this.options.logger?.warn("Shared revision store sync failed", {
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }, interval);
        (this.revisionSyncTimer as unknown as { unref?: () => void }).unref?.();
      }
    }
  }

  getRegistry(): ContractRegistry {
    return this.registry;
  }

  getRevisionStore(): RevisionStore | undefined {
    return this.revisionStore;
  }

  /**
   * Registers a listener invoked whenever active tools change across any tenant
   * (via contract publication, activation, disabling, or rollback).
   * Returns an unsubscribe function.
   */
  onToolsChanged(listener: () => void | Promise<void>): () => void {
    if (typeof listener !== "function") {
      throw new TypeError("listener must be a function");
    }
    this.toolChangeListeners.add(listener);
    return () => {
      this.toolChangeListeners.delete(listener);
    };
  }

  private async notifyToolsChanged(): Promise<void> {
    for (const listener of this.toolChangeListeners) {
      try {
        await listener();
      } catch {
        // Notification listeners must not interrupt runtime operations
      }
    }
  }

  /**
   * Publishes a new contract revision. Compiles in isolation, validates
   * destination allowlist and tools, registers the candidate revision, and
   * atomically activates it if autoActivate is true (the default).
   */
  async publishContract(
    options: PublishContractOptions,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      let tools: readonly ToolDefinition[];
      let sourceHash: string;
      let revisionMetadata: Readonly<Record<string, unknown>> | undefined =
        options.metadata;

      if (options.source !== undefined) {
        if (typeof options.source !== "string" || options.source.length === 0) {
          throw new GatewayError(
            "COMPILATION_FAILED",
            "Contract source must be a non-empty string",
          );
        }

        const compileResult = compileOpenApi(options.source, {
          strict: options.strict ?? true,
        });
        if (
          compileResult.diagnostics.some((d) => d.severity === "error") ||
          compileResult.tools.length === 0
        ) {
          const errors = compileResult.diagnostics
            .filter((d) => d.severity === "error")
            .map((d) => d.message)
            .join("; ");
          throw new GatewayError(
            "COMPILATION_FAILED",
            `Failed to compile OpenAPI contract for '${options.contractName}': ${errors || "No valid operations found"}`,
          );
        }

        sourceHash = compileResult.sourceHash;
        // Record each operation's HTTP method so bundle resolution can reject a
        // cache override on a mutation without recompiling the source.
        const operationMethods: Record<string, string> = {};
        const operationPaths: Record<string, string> = {};
        for (const compiled of compileResult.tools) {
          operationMethods[compiled.name] = compiled.method;
          operationPaths[compiled.name] = compiled.path;
        }
        revisionMetadata = {
          ...(options.metadata ?? {}),
          operationMethods,
          operationPaths,
        };

        // Build tools using UpstreamExecutor bound to this contract's network and auth policy
        const executor = createUpstreamExecutor({
          baseUrl: options.destinationPolicy.baseUrl,
          allowedHosts: options.destinationPolicy.allowedHosts,
          ...(options.destinationPolicy.allowInsecureHttp !== undefined
            ? { allowInsecureHttp: options.destinationPolicy.allowInsecureHttp }
            : {}),
          ...(options.limits?.maxResponseBytes !== undefined
            ? { maxResponseBytes: options.limits.maxResponseBytes }
            : {}),
          ...(options.limits?.maxRequestBytes !== undefined
            ? { maxRequestBytes: options.limits.maxRequestBytes }
            : {}),
          ...(options.limits?.maxRedirects !== undefined
            ? { maxRedirects: options.limits.maxRedirects }
            : {}),
          ...(options.limits?.timeoutMs !== undefined
            ? { timeoutMs: options.limits.timeoutMs }
            : {}),
          ownerTenantId: options.tenantId,
          ...(this.options.resolveHost
            ? { resolveHost: this.options.resolveHost }
            : {}),
          ...(this.options.transport
            ? { transport: this.options.transport }
            : {}),
          ...(options.authConfig?.credentialProvider
            ? { credentialProvider: options.authConfig.credentialProvider }
            : {}),
        });

        tools = executor.createTools(compileResult.tools);
      } else if (options.tools !== undefined) {
        if (!Array.isArray(options.tools) || options.tools.length === 0) {
          throw new GatewayError(
            "POLICY_VIOLATION",
            "Contract tools must be a non-empty array",
          );
        }
        tools = options.tools;
        sourceHash = createHash("sha256")
          .update(
            options.tools
              .map(
                (t) =>
                  `${t.name}:${t.description ?? ""}:${JSON.stringify(t.inputSchema)}`,
              )
              .join(";"),
          )
          .digest("hex");
      } else {
        throw new GatewayError(
          "POLICY_VIOLATION",
          "Either 'source' or 'tools' must be supplied when publishing a contract",
        );
      }

      // If contract specifies requiredScopes in authConfig, merge into each tool's requiredScopes
      if (
        options.authConfig?.requiredScopes &&
        options.authConfig.requiredScopes.length > 0
      ) {
        const extraScopes = options.authConfig.requiredScopes;
        tools = tools.map((t) => ({
          ...t,
          operation: {
            ...t.operation,
            requiredScopes: [
              ...new Set([
                ...(t.operation?.requiredScopes ?? []),
                ...extraScopes,
              ]),
            ],
          },
        }));
      }

      const candidate = this.registry.createRevision({
        tenantId: options.tenantId,
        contractName: options.contractName,
        sourceHash,
        tools,
        destinationPolicy: options.destinationPolicy,
        ...(options.authConfig !== undefined
          ? { authConfig: options.authConfig }
          : {}),
        ...(options.limits !== undefined ? { limits: options.limits } : {}),
        ...(revisionMetadata !== undefined
          ? { metadata: revisionMetadata }
          : {}),
        ...(this.options.now !== undefined ? { now: this.options.now } : {}),
      });

      await this.persistRevision(candidate);

      await this.emitAudit({
        type: "contract_published",
        timestamp: this.now(),
        tenantId: options.tenantId,
        contractName: options.contractName,
        revisionId: candidate.revisionId,
        toolCount: candidate.tools.length,
        details: {
          sourceHash: candidate.sourceHash,
          baseUrl: candidate.destinationPolicy.baseUrl,
          allowedHosts: [...candidate.destinationPolicy.allowedHosts],
        },
      });

      if (options.autoActivate !== false) {
        const { activatedRevision, previousRevision } =
          this.registry.activateRevision(
            options.tenantId,
            options.contractName,
            candidate.revisionId,
          );

        await this.persistRevision(activatedRevision, true);
        if (previousRevision) {
          await this.persistRevision(previousRevision, true);
        }
        await this.persistActive(activatedRevision);
        this.rebuildActiveRuntime();

        await this.emitAudit({
          type: "contract_activated",
          timestamp: this.now(),
          tenantId: options.tenantId,
          contractName: options.contractName,
          revisionId: activatedRevision.revisionId,
          ...(previousRevision?.revisionId !== undefined
            ? { previousRevisionId: previousRevision.revisionId }
            : {}),
          toolCount: activatedRevision.tools.length,
        });

        await this.notifyToolsChanged();

        return activatedRevision;
      }

      return candidate;
    });
  }

  /**
   * Publishes a curated bundle as the derived contract `bundle:<id>`.
   *
   * Selected tools delegate to the handlers of their source contract
   * revisions. Publish fails closed on an empty, oversized, colliding, or
   * unresolvable selection, and destination allowlists are intersected across
   * sources so a bundle can never widen network access.
   */
  async publishBundle(
    options: PublishBundleOptions,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      const resolved = resolveBundleSelection(this.registry, options);

      const candidate = this.registry.createRevision({
        tenantId: options.tenantId,
        contractName: resolved.contractName,
        sourceHash: resolved.sourceHash,
        tools: [...resolved.tools],
        destinationPolicy: resolved.destinationPolicy,
        ...(resolved.requiredScopes.length > 0
          ? { authConfig: { requiredScopes: resolved.requiredScopes } }
          : {}),
        ...(resolved.limits !== undefined ? { limits: resolved.limits } : {}),
        metadata: {
          ...(options.metadata ?? {}),
          bundle: resolved.definition,
        },
        ...(this.options.now !== undefined ? { now: this.options.now } : {}),
      });

      await this.persistRevision(candidate);

      await this.emitAudit({
        type: "contract_published",
        timestamp: this.now(),
        tenantId: options.tenantId,
        contractName: resolved.contractName,
        revisionId: candidate.revisionId,
        toolCount: candidate.tools.length,
        details: {
          bundleId: resolved.definition.bundleId,
          sourceHash: candidate.sourceHash,
          baseUrl: candidate.destinationPolicy.baseUrl,
          allowedHosts: [...candidate.destinationPolicy.allowedHosts],
          sources: resolved.definition.tools.map((tool) => ({
            contract: tool.contract,
            tool: tool.tool,
            revisionId: tool.revisionId,
          })),
        },
      });

      if (options.autoActivate === false) {
        return candidate;
      }

      const { activatedRevision, previousRevision } =
        this.registry.activateRevision(
          options.tenantId,
          resolved.contractName,
          candidate.revisionId,
        );

      await this.persistRevision(activatedRevision, true);
      if (previousRevision) {
        await this.persistRevision(previousRevision, true);
      }
      await this.persistActive(activatedRevision);
      this.rebuildActiveRuntime();

      await this.emitAudit({
        type: "contract_activated",
        timestamp: this.now(),
        tenantId: options.tenantId,
        contractName: resolved.contractName,
        revisionId: activatedRevision.revisionId,
        ...(previousRevision?.revisionId !== undefined
          ? { previousRevisionId: previousRevision.revisionId }
          : {}),
        toolCount: activatedRevision.tools.length,
      });

      await this.notifyToolsChanged();

      return activatedRevision;
    });
  }

  /**
   * Publishes an external MCP server as a proxy contract revision.
   * Connects to the external server via stdio, HTTP, or custom transport,
   * discovers its tools via tools/list, wraps each tool with ChainMcp policies,
   * registers the candidate revision in the registry, and optionally activates it.
   */
  async publishProxyContract(
    options: PublishProxyContractOptions,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      // 1. Determine destination policy defaults based on transport
      let defaultBaseUrl: string;
      let defaultAllowedHosts: string[];
      let allowInsecureHttp = options.destinationPolicy?.allowInsecureHttp;

      if (options.proxy.transport === "http") {
        if (!options.proxy.url) {
          throw new GatewayError(
            "DESTINATION_INVALID",
            "Proxy transport 'http' requires 'url'",
          );
        }
        let url: URL;
        try {
          url = new URL(options.proxy.url);
        } catch (err) {
          throw new GatewayError(
            "DESTINATION_INVALID",
            `Invalid proxy HTTP URL '${options.proxy.url}'`,
            { cause: err },
          );
        }
        defaultBaseUrl = url.origin;
        defaultAllowedHosts = [url.hostname];
        if (allowInsecureHttp === undefined && url.protocol === "http:") {
          allowInsecureHttp = true;
        }
      } else if (options.proxy.transport === "stdio") {
        defaultBaseUrl = "stdio://local";
        defaultAllowedHosts = ["local"];
        if (allowInsecureHttp === undefined) {
          allowInsecureHttp = true;
        }
      } else if (options.proxy.transport === "custom") {
        defaultBaseUrl = "custom://local";
        defaultAllowedHosts = ["local"];
        if (allowInsecureHttp === undefined) {
          allowInsecureHttp = true;
        }
      } else {
        throw new GatewayError(
          "DESTINATION_INVALID",
          `Unsupported proxy transport '${String(options.proxy.transport)}'`,
        );
      }

      const destinationPolicy: ContractDestinationPolicy = {
        baseUrl: options.destinationPolicy?.baseUrl ?? defaultBaseUrl,
        allowedHosts:
          options.destinationPolicy?.allowedHosts ?? defaultAllowedHosts,
        ...(allowInsecureHttp !== undefined ? { allowInsecureHttp } : {}),
      };

      // 2. Validate SSRF: if transport is HTTP, verify destination URL host is permitted by destinationPolicy
      if (options.proxy.transport === "http" && options.proxy.url) {
        const proxyUrl = new URL(options.proxy.url);
        const proxyHost = proxyUrl.hostname.toLowerCase();
        const allowed = destinationPolicy.allowedHosts.map((h) =>
          normalizeAllowedHost(h),
        );
        if (!allowed.includes(proxyHost)) {
          throw new GatewayError(
            "DESTINATION_INVALID",
            `Proxy URL hostname '${proxyHost}' is not in allowedHosts [${allowed.join(", ")}]`,
          );
        }
      }

      // 3. Instantiate and connect McpProxyAdapter
      const adapter = new McpProxyAdapter({
        tenantId: options.tenantId,
        contractName: options.contractName,
        proxy: options.proxy,
        ...(options.authConfig?.requiredScopes
          ? { requiredScopes: options.authConfig.requiredScopes }
          : {}),
        ...(this.options.defaultTimeoutMs !== undefined
          ? { defaultTimeoutMs: this.options.defaultTimeoutMs }
          : {}),
      });

      await adapter.connect();

      const tools = adapter.getTools();
      if (tools.length === 0) {
        await adapter.close();
        throw new GatewayError(
          "POLICY_VIOLATION",
          "External MCP server did not expose any tools",
        );
      }

      // Deterministic sourceHash for proxy contract based on discovered tools and transport
      const proxySourceDesc = `${options.proxy.transport}:${options.proxy.url ?? options.proxy.command ?? "custom"}`;
      const sourceHash = createHash("sha256")
        .update(
          `${proxySourceDesc};${tools.map((t) => `${t.name}:${t.description ?? ""}:${JSON.stringify(t.inputSchema)}`).join(";")}`,
        )
        .digest("hex");

      let candidate: ContractRevision;
      try {
        candidate = this.registry.createRevision({
          tenantId: options.tenantId,
          contractName: options.contractName,
          sourceHash,
          tools,
          destinationPolicy,
          ...(options.authConfig !== undefined
            ? { authConfig: options.authConfig }
            : {}),
          ...(options.limits !== undefined ? { limits: options.limits } : {}),
          ...(options.metadata !== undefined
            ? { metadata: options.metadata }
            : {}),
          ...(this.options.now !== undefined ? { now: this.options.now } : {}),
        });
      } catch (err) {
        await adapter.close();
        throw err;
      }

      try {
        await this.persistRevision(candidate);
      } catch (error) {
        await adapter.close();
        throw error;
      }

      this.managedProxyAdapters.set(candidate.revisionId, adapter);

      await this.emitAudit({
        type: "proxy_connected",
        timestamp: this.now(),
        tenantId: options.tenantId,
        contractName: options.contractName,
        revisionId: candidate.revisionId,
        toolCount: candidate.tools.length,
        details: {
          transport: options.proxy.transport,
          sourceHash: candidate.sourceHash,
          baseUrl: candidate.destinationPolicy.baseUrl,
          allowedHosts: [...candidate.destinationPolicy.allowedHosts],
        },
      });

      await this.emitAudit({
        type: "contract_published",
        timestamp: this.now(),
        tenantId: options.tenantId,
        contractName: options.contractName,
        revisionId: candidate.revisionId,
        toolCount: candidate.tools.length,
        details: {
          sourceHash: candidate.sourceHash,
          baseUrl: candidate.destinationPolicy.baseUrl,
          allowedHosts: [...candidate.destinationPolicy.allowedHosts],
        },
      });

      if (options.autoActivate !== false) {
        const { activatedRevision, previousRevision } =
          this.registry.activateRevision(
            options.tenantId,
            options.contractName,
            candidate.revisionId,
          );

        await this.persistRevision(activatedRevision, true);
        if (previousRevision) {
          await this.persistRevision(previousRevision, true);
        }
        await this.persistActive(activatedRevision);
        this.rebuildActiveRuntime();

        await this.emitAudit({
          type: "contract_activated",
          timestamp: this.now(),
          tenantId: options.tenantId,
          contractName: options.contractName,
          revisionId: activatedRevision.revisionId,
          ...(previousRevision?.revisionId !== undefined
            ? { previousRevisionId: previousRevision.revisionId }
            : {}),
          toolCount: activatedRevision.tools.length,
        });

        await this.notifyToolsChanged();

        return activatedRevision;
      }

      return candidate;
    });
  }

  /**
   * Rejects a pending candidate revision without activating it.
   */
  async rejectRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      const rejected = this.registry.rejectRevision(
        tenantId,
        contractName,
        revisionId,
      );
      await this.persistRevision(rejected, true);

      await this.emitAudit({
        type: "contract_revision_rejected",
        timestamp: this.now(),
        tenantId,
        contractName,
        revisionId: rejected.revisionId,
        toolCount: rejected.tools.length,
      });

      return rejected;
    });
  }

  /**
   * Atomically activates a candidate or superseded revision.
   */
  async activateRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      const { activatedRevision, previousRevision } =
        this.registry.activateRevision(tenantId, contractName, revisionId);

      await this.persistRevision(activatedRevision, true);
      if (previousRevision) {
        await this.persistRevision(previousRevision, true);
      }
      await this.persistActive(activatedRevision);
      this.rebuildActiveRuntime();

      await this.emitAudit({
        type: "contract_activated",
        timestamp: this.now(),
        tenantId,
        contractName,
        revisionId: activatedRevision.revisionId,
        ...(previousRevision?.revisionId !== undefined
          ? { previousRevisionId: previousRevision.revisionId }
          : {}),
        toolCount: activatedRevision.tools.length,
      });

      await this.notifyToolsChanged();

      return activatedRevision;
    });
  }

  /**
   * Atomically disables a contract. Its tools become immediately invisible
   * and uncallable to callers.
   */
  async disableContract(
    tenantId: string,
    contractName: string,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      const disabledRevision = this.registry.disableRevision(
        tenantId,
        contractName,
      );

      await this.persistRevision(disabledRevision, true);
      await this.persistClearActive(tenantId, contractName);
      this.rebuildActiveRuntime();

      await this.emitAudit({
        type: "contract_disabled",
        timestamp: this.now(),
        tenantId,
        contractName,
        revisionId: disabledRevision.revisionId,
        toolCount: disabledRevision.tools.length,
      });

      await this.notifyToolsChanged();

      return disabledRevision;
    });
  }

  /**
   * Atomically rolls back a contract to a target revision in its history.
   */
  async rollbackContract(
    tenantId: string,
    contractName: string,
    targetRevisionId: string,
  ): Promise<ContractRevision> {
    return this.mutex.runExclusive(async () => {
      const { reactivatedRevision, rolledBackRevision } =
        this.registry.rollbackRevision(
          tenantId,
          contractName,
          targetRevisionId,
        );

      await this.persistRevision(reactivatedRevision, true);
      if (rolledBackRevision) {
        await this.persistRevision(rolledBackRevision, true);
      }
      await this.persistActive(reactivatedRevision);
      this.rebuildActiveRuntime();

      await this.emitAudit({
        type: "contract_rolled_back",
        timestamp: this.now(),
        tenantId,
        contractName,
        revisionId: reactivatedRevision.revisionId,
        ...(rolledBackRevision?.revisionId !== undefined
          ? { previousRevisionId: rolledBackRevision.revisionId }
          : {}),
        toolCount: reactivatedRevision.tools.length,
        ...(rolledBackRevision?.revisionId !== undefined
          ? {
              details: {
                rolledBackFromRevisionId: rolledBackRevision.revisionId,
              },
            }
          : {}),
      });

      await this.notifyToolsChanged();

      return reactivatedRevision;
    });
  }

  /**
   * Reconciles this replica's registry with the shared revision store.
   *
   * For every tenant/contract pair this replica knows, the shared active
   * pointer is treated as authoritative: a revision another replica activated
   * is activated here when it is materialized locally, and a contract another
   * replica disabled is disabled here. Revisions this replica never published
   * are reported under `missing`; their tool handlers only exist in the
   * process that published them. Nothing is written back to the store.
   */
  async syncRevisions(): Promise<RevisionSyncResult> {
    const store = this.revisionStore;
    if (!store) {
      throw new GatewayError(
        "REVISION_STORE_UNAVAILABLE",
        "syncRevisions requires a shared revision store",
      );
    }

    return this.mutex.runExclusive(async () => {
      const activated: RevisionSyncOutcome[] = [];
      const deactivated: RevisionSyncOutcome[] = [];
      const missing: RevisionSyncOutcome[] = [];
      const errors: Array<{
        tenantId: string;
        contractName: string;
        revisionId?: string;
        message: string;
      }> = [];
      let changed = false;

      for (const { tenantId, contractName } of this.registry.listContracts()) {
        let sharedActive;
        try {
          sharedActive = await store.getActive(tenantId, contractName);
        } catch (error) {
          errors.push({
            tenantId,
            contractName,
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        const localActive = this.registry.getActiveRevision(
          tenantId,
          contractName,
        );

        if (sharedActive) {
          if (localActive?.revisionId === sharedActive.revisionId) {
            continue;
          }

          const local = this.registry.getRevision(sharedActive.revisionId);
          if (
            !local ||
            local.tenantId !== tenantId ||
            local.contractName !== contractName
          ) {
            missing.push({
              tenantId,
              contractName,
              revisionId: sharedActive.revisionId,
            });
            continue;
          }

          try {
            const { activatedRevision, previousRevision } =
              this.registry.activateRevision(
                tenantId,
                contractName,
                sharedActive.revisionId,
              );
            activated.push({
              tenantId,
              contractName,
              revisionId: activatedRevision.revisionId,
            });
            changed = true;
            await this.emitAudit({
              type: "contract_activated",
              timestamp: this.now(),
              tenantId,
              contractName,
              revisionId: activatedRevision.revisionId,
              ...(previousRevision?.revisionId !== undefined
                ? { previousRevisionId: previousRevision.revisionId }
                : {}),
              toolCount: activatedRevision.tools.length,
              details: { source: "revision_store_sync" },
            });
          } catch (error) {
            errors.push({
              tenantId,
              contractName,
              revisionId: sharedActive.revisionId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
          continue;
        }

        // No shared active pointer means the contract was disabled, but only
        // if the store has recorded revisions for it. An empty history is a
        // store that has not seen this contract yet, not an instruction.
        if (!localActive) {
          continue;
        }
        let stored: readonly StoredContractRevision[];
        try {
          stored = await store.listRevisions(tenantId, contractName);
        } catch (error) {
          errors.push({
            tenantId,
            contractName,
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        if (stored.length === 0) {
          continue;
        }

        try {
          const disabled = this.registry.disableRevision(
            tenantId,
            contractName,
          );
          deactivated.push({
            tenantId,
            contractName,
            revisionId: disabled.revisionId,
          });
          changed = true;
          await this.emitAudit({
            type: "contract_disabled",
            timestamp: this.now(),
            tenantId,
            contractName,
            revisionId: disabled.revisionId,
            toolCount: disabled.tools.length,
            details: { source: "revision_store_sync" },
          });
        } catch (error) {
          errors.push({
            tenantId,
            contractName,
            revisionId: localActive.revisionId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (changed) {
        this.rebuildActiveRuntime();
        await this.notifyToolsChanged();
      }

      return { activated, deactivated, missing, errors };
    });
  }

  /**
   * Lists tools scoped strictly to the caller's tenant.
   * Calls without a context fail closed with AUTH_REQUIRED.
   */
  listTools(context?: ToolContext): ReadonlyArray<ToolSummary> {
    return this.activeRuntime.listTools(context);
  }

  /**
   * Invokes a tool scoped to the caller's tenant.
   * Unknown tools or tools of other tenants fail closed with TOOL_NOT_FOUND.
   */
  async callTool(
    name: string,
    input: unknown,
    context: ToolContext | ToolContextFactory,
  ): Promise<unknown> {
    return this.activeRuntime.callTool(name, input, context);
  }

  async invalidateCachedResult(
    name: string,
    input: unknown,
    context: ToolContext,
  ): Promise<void> {
    return this.activeRuntime.invalidateCachedResult?.(name, input, context);
  }

  register(tool: ToolDefinition): void {
    this.activeRuntime.register(tool);
  }

  async registerSource(source: ToolSource): Promise<void> {
    await this.activeRuntime.registerSource?.(source);
  }

  /**
   * Returns a read-only runtime scoped to the active revision of one
   * tenant/contract pair. The runtime resolves the active revision on every
   * listing and invocation, so bundle activation, rollback, and disable take
   * effect without restarting the transport.
   */
  getContractRuntime(tenantId: string, contractName: string): ToolRuntime {
    let runtime: InMemoryToolRuntime | undefined;
    let runtimeRevisionId: string | undefined;

    const resolveRuntime = (): InMemoryToolRuntime | undefined => {
      const active = this.registry.getActiveRevision(tenantId, contractName);
      if (active === undefined) return undefined;
      if (runtime === undefined || runtimeRevisionId !== active.revisionId) {
        runtime = this.buildRuntime([active]);
        runtimeRevisionId = active.revisionId;
      }
      return runtime;
    };

    const assertTenant = (context: ToolContext): void => {
      if (context.tenantId !== tenantId) {
        throw new RuntimeError("AUTH_FORBIDDEN", "Access denied");
      }
    };

    return {
      tenantMode: "multi-tenant",
      register(): void {
        throw new RuntimeError(
          "CONFIG_INVALID",
          "Scoped contract runtime is read-only",
        );
      },
      listTools: (context?: ToolContext) => {
        if (context === undefined) {
          throw new RuntimeError(
            "AUTH_REQUIRED",
            "Listing tools requires a caller context",
          );
        }
        assertTenant(context);
        const current = resolveRuntime();
        return current === undefined ? [] : current.listTools(context);
      },
      callTool: async (
        name: string,
        input: unknown,
        contextOrFactory: ToolContext | ToolContextFactory,
      ): Promise<unknown> => {
        const factory: ToolContextFactory =
          typeof contextOrFactory === "function"
            ? async () => {
                const context = await contextOrFactory();
                assertTenant(context);
                return context;
              }
            : () => contextOrFactory;
        const current = resolveRuntime();
        if (current === undefined) {
          throw new RuntimeError(
            "TOOL_NOT_FOUND",
            `Tool '${name}' was not found`,
          );
        }
        return current.callTool(name, input, factory);
      },
      invalidateCachedResult: async (
        name: string,
        input: unknown,
        context: ToolContext,
      ): Promise<void> => {
        assertTenant(context);
        const current = resolveRuntime();
        if (current === undefined) return;
        await current.invalidateCachedResult?.(name, input, context);
      },
    };
  }

  /**
   * Rebuilds an isolated runtime snapshot containing tools from all
   * currently active revisions across all tenants, and atomically swaps it.
   */
  private rebuildActiveRuntime(): void {
    this.activeRuntime = this.buildRuntime(this.registry.listActiveRevisions());
  }

  private buildEmptyRuntime(): InMemoryToolRuntime {
    return this.buildRuntime([]);
  }

  private buildRuntime(
    revisions: readonly ContractRevision[],
  ): InMemoryToolRuntime {
    const authorizer: Authorizer =
      this.options.authorizer ?? new OperationScopeAuthorizer();
    const runtime = new InMemoryToolRuntime({
      tenantMode: "multi-tenant",
      authorizer,
      ...(this.options.rateLimiter !== undefined
        ? { rateLimiter: this.options.rateLimiter }
        : {}),
      ...(this.options.cache !== undefined
        ? { cache: this.options.cache }
        : {}),
      ...(this.options.tokenizer !== undefined
        ? { tokenizer: this.options.tokenizer }
        : {}),
      ...(this.options.projector !== undefined
        ? { projector: this.options.projector }
        : {}),
      ...(this.options.metrics !== undefined
        ? { metrics: this.options.metrics }
        : {}),
      ...(this.options.tracer !== undefined
        ? { tracer: this.options.tracer }
        : {}),
      ...(this.options.logger !== undefined
        ? { logger: this.options.logger }
        : {}),
      ...(this.options.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: this.options.defaultTimeoutMs }
        : {}),
      ...(this.options.now !== undefined ? { now: this.options.now } : {}),
      ...(this.options.monotonicNow !== undefined
        ? { monotonicNow: this.options.monotonicNow }
        : {}),
    });
    for (const revision of revisions) {
      for (const tool of revision.tools) {
        runtime.register(tool);
      }
    }
    return runtime;
  }

  /**
   * Gracefully shuts down the dynamic gateway, clearing active tool runtime
   * and closing all managed external MCP proxy client transports.
   */
  async close(): Promise<void> {
    return this.mutex.runExclusive(async () => {
      if (this.revisionSyncTimer) {
        clearInterval(this.revisionSyncTimer);
        this.revisionSyncTimer = undefined;
      }
      const adapters = Array.from(this.managedProxyAdapters.values());
      this.managedProxyAdapters.clear();
      await Promise.all(adapters.map((a) => a.close()));
      this.toolChangeListeners.clear();
      this.activeRuntime = this.buildEmptyRuntime();
      if (this.revisionStore?.close) {
        try {
          await this.revisionStore.close();
        } catch (error) {
          this.options.logger?.warn("Shared revision store close failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
  }

  /**
   * Emits a gateway audit event to the configured logger and audit sink.
   */
  async emitAudit(event: GatewayAuditEvent): Promise<void> {
    this.options.logger?.audit?.(`Gateway audit: ${event.type}`, {
      ...event,
      category: "audit",
    });

    if (this.options.auditSink) {
      try {
        await this.options.auditSink(event);
      } catch (err) {
        this.options.logger?.warn("Gateway auditSink invocation failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private storedRevision(revision: ContractRevision): StoredContractRevision {
    const requiredScopes = revision.authConfig?.requiredScopes;
    return {
      revisionId: revision.revisionId,
      tenantId: revision.tenantId,
      contractName: revision.contractName,
      sourceHash: revision.sourceHash,
      createdAt: revision.createdAt,
      status: revision.status,
      tools: revision.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations === undefined
          ? {}
          : { annotations: { ...tool.annotations } }),
      })),
      destinationPolicy: {
        baseUrl: revision.destinationPolicy.baseUrl,
        allowedHosts: [...revision.destinationPolicy.allowedHosts],
        ...(revision.destinationPolicy.allowInsecureHttp !== undefined
          ? {
              allowInsecureHttp: revision.destinationPolicy.allowInsecureHttp,
            }
          : {}),
      },
      // `credentialProvider` is executable secret material and is never
      // persisted. Only the authorization scopes travel with the record.
      ...(requiredScopes && requiredScopes.length > 0
        ? { authConfig: { requiredScopes: [...requiredScopes] } }
        : {}),
      ...(revision.limits !== undefined
        ? { limits: { ...revision.limits } }
        : {}),
      ...(revision.metadata !== undefined
        ? { metadata: revision.metadata }
        : {}),
      storedAt: this.now(),
    };
  }

  private async persistRevision(
    revision: ContractRevision,
    updateLifecycle = false,
  ): Promise<void> {
    const store = this.revisionStore;
    if (!store) return;
    try {
      await store.putRevision(this.storedRevision(revision), {
        updateLifecycle,
      });
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(
        "REVISION_STORE_UNAVAILABLE",
        `Failed to persist revision '${revision.revisionId}' for contract '${revision.contractName}': ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private async persistActive(revision: ContractRevision): Promise<void> {
    const store = this.revisionStore;
    if (!store) return;
    try {
      await store.setActive({
        tenantId: revision.tenantId,
        contractName: revision.contractName,
        revisionId: revision.revisionId,
        updatedAt: this.now(),
      });
    } catch (error) {
      throw new GatewayError(
        "REVISION_STORE_UNAVAILABLE",
        `Failed to record active revision '${revision.revisionId}' for contract '${revision.contractName}': ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private async persistClearActive(
    tenantId: string,
    contractName: string,
  ): Promise<void> {
    const store = this.revisionStore;
    if (!store) return;
    try {
      await store.clearActive(tenantId, contractName);
    } catch (error) {
      throw new GatewayError(
        "REVISION_STORE_UNAVAILABLE",
        `Failed to clear the active revision for contract '${contractName}': ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }
}
