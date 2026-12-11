import {
  createStorageDriverFromConfig,
  type GatewayConfig,
} from "@chainmcp/config";
import {
  activateStoredRevision,
  disableStoredRevision,
  GatewayError,
  KeyValueRevisionStore,
  rollbackStoredRevision,
  type RevisionStore,
  type StoredContractRevision,
} from "@chainmcp/gateway";
import type { StorageDriver } from "@chainmcp/storage";

import {
  resolveGatewayConfigFile,
  loadGatewayConfig,
} from "./gateway-serve.js";
import type {
  GatewayRevisionCommandOptions,
  GatewayRevisionCommandResult,
} from "../types.js";

interface RevisionSummary {
  readonly revisionId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly status: string;
  readonly active: boolean;
  readonly createdAt: number;
  readonly storedAt: number;
  readonly toolCount: number;
  readonly tools: readonly string[];
}

function resolveTenant(
  options: GatewayRevisionCommandOptions,
  config: GatewayConfig,
): string {
  const tenantId = options.tenantId ?? config.tenant;
  if (!tenantId) {
    throw new Error(
      "Tenant required: pass --tenant <id> or set `tenant` in the gateway configuration.",
    );
  }
  return tenantId;
}

function summarize(
  revision: StoredContractRevision,
  activeRevisionId: string | undefined,
): RevisionSummary {
  return {
    revisionId: revision.revisionId,
    tenantId: revision.tenantId,
    contractName: revision.contractName,
    status: revision.status,
    active: revision.revisionId === activeRevisionId,
    createdAt: revision.createdAt,
    storedAt: revision.storedAt,
    toolCount: revision.tools.length,
    tools: revision.tools.map((tool) => tool.name),
  };
}

function formatError(error: unknown): string {
  if (error instanceof GatewayError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export async function gatewayRevisionCommand(
  options: GatewayRevisionCommandOptions = {},
): Promise<GatewayRevisionCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const log = options.io?.stdout ?? console.log;
  const errLog = options.io?.stderr ?? console.error;
  const action = options.action ?? "list";

  let storage: StorageDriver | undefined;
  try {
    const configPath = await resolveGatewayConfigFile(options.config, cwd);
    const { config } = await loadGatewayConfig(configPath);

    if (!config.revisionRegistry.enabled) {
      throw new Error(
        "Gateway revision control requires `revisionRegistry.enabled: true` with content-addressed revision IDs.",
      );
    }

    const tenantId = resolveTenant(options, config);
    storage = createStorageDriverFromConfig(config.storage);
    if (!storage) {
      throw new Error(
        "Gateway revision control requires `storage.enabled: true` in the gateway configuration.",
      );
    }
    await storage.init();
    const store: RevisionStore = new KeyValueRevisionStore({
      store: storage.getKeyValueStore(config.revisionRegistry.namespace),
    });

    if (action === "list") {
      const revisions = await store.listRevisions(tenantId, options.contract);
      const activeByContract = new Map<string, string>();
      for (const contractName of new Set(
        revisions.map((revision) => revision.contractName),
      )) {
        const pointer = await store.getActive(tenantId, contractName);
        if (pointer) activeByContract.set(contractName, pointer.revisionId);
      }
      const summaries = revisions.map((revision) =>
        summarize(revision, activeByContract.get(revision.contractName)),
      );

      if (options.json) {
        log(
          JSON.stringify(
            { ok: true, action, tenantId, revisions: summaries },
            null,
            2,
          ),
        );
      } else if (summaries.length === 0) {
        log(`No persisted revisions for tenant '${tenantId}'.`);
      } else {
        log(`Persisted revisions for tenant '${tenantId}':`);
        for (const summary of summaries) {
          const marker = summary.active ? "*" : " ";
          log(
            `${marker} ${summary.contractName} ${summary.revisionId} [${summary.status}] ${summary.toolCount} tools (${new Date(summary.createdAt).toISOString()})`,
          );
        }
      }
      return { ok: true, action, tenantId, revisions: summaries };
    }

    if (!options.contract) {
      throw new Error(`Gateway ${action} requires --contract <name>.`);
    }
    if (action !== "disable" && !options.revisionId) {
      throw new Error(`Gateway ${action} requires --revision <revisionId>.`);
    }

    if (action === "disable") {
      const disabled = await disableStoredRevision(store, {
        tenantId,
        contractName: options.contract,
      });
      const summary = summarize(
        disabled.revision,
        disabled.revision.revisionId,
      );

      if (options.json) {
        log(
          JSON.stringify(
            { ok: true, action, tenantId, revision: summary },
            null,
            2,
          ),
        );
      } else {
        log(
          `Disabled contract '${summary.contractName}' (tenant '${summary.tenantId}').`,
        );
      }

      return { ok: true, action, tenantId, revision: summary };
    }

    const transition =
      action === "activate"
        ? activateStoredRevision(store, {
            tenantId,
            contractName: options.contract,
            revisionId: options.revisionId as string,
          })
        : rollbackStoredRevision(store, {
            tenantId,
            contractName: options.contract,
            revisionId: options.revisionId as string,
          });
    const result = await transition;
    const summary = summarize(result.revision, result.revision.revisionId);

    if (options.json) {
      log(
        JSON.stringify(
          {
            ok: true,
            action,
            tenantId,
            revision: summary,
            previousRevision: result.previousRevision
              ? summarize(result.previousRevision, result.revision.revisionId)
              : undefined,
          },
          null,
          2,
        ),
      );
    } else if (action === "activate") {
      log(
        `Activated revision ${summary.revisionId} for contract '${summary.contractName}' (tenant '${summary.tenantId}').`,
      );
    } else {
      log(
        `Rolled back contract '${summary.contractName}' to revision ${summary.revisionId} (tenant '${summary.tenantId}').`,
      );
    }

    return {
      ok: true,
      action,
      tenantId,
      revision: summary,
    };
  } catch (error) {
    const message = formatError(error);
    if (options.json) {
      log(JSON.stringify({ ok: false, action, error: message }, null, 2));
    } else {
      errLog(`Gateway revision error: ${message}`);
    }
    return { ok: false, action, error: message };
  } finally {
    await storage?.close();
  }
}
