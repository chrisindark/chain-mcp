import type { CompileDiagnostic } from "@chainmcp/compiler";
import type {
  ContractDestinationPolicy,
  ContractLimits,
} from "@chainmcp/gateway";
import type { KeyValueStore, StorageDriver } from "@chainmcp/storage";

import type {
  DeclarativeAdminSpecSourceKind,
  DeclarativeAdminSpecToolSummary,
} from "./types.js";

const SOURCE_FORMAT_VERSION = 1 as const;
const SOURCE_STORE_NAMESPACE = "chainmcp_admin_sources";
const SOURCE_KEY_PREFIX = "source:";
const CONTENT_KEY_PREFIX = "content:";
const LIST_LIMIT = 1_000;

export interface StoredSpecSourceRevision {
  readonly revisionId: string;
  readonly createdAt: number;
  readonly sourceKind: DeclarativeAdminSpecSourceKind;
  readonly specUrl?: string | undefined;
  readonly strict: boolean;
  readonly sourceHash: string;
  readonly contractRevision: string;
  readonly toolCount: number;
  readonly tools: readonly DeclarativeAdminSpecToolSummary[];
  readonly diagnostics: readonly CompileDiagnostic[];
}

export interface StoredSpecSourceMeta {
  readonly formatVersion: typeof SOURCE_FORMAT_VERSION;
  readonly tenantId: string;
  readonly contractName: string;
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly limits?: ContractLimits | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly activeRevisionId?: string | undefined;
  readonly revisions: readonly StoredSpecSourceRevision[];
}

function sourceKey(tenantId: string, contractName: string): string {
  return `${SOURCE_KEY_PREFIX}${encodeURIComponent(tenantId)}:${contractName}`;
}

function contentKey(
  tenantId: string,
  contractName: string,
  revisionId: string,
): string {
  return `${CONTENT_KEY_PREFIX}${encodeURIComponent(tenantId)}:${contractName}:${revisionId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMeta(value: unknown): StoredSpecSourceMeta | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.tenantId !== "string" ||
    typeof value.contractName !== "string" ||
    !isRecord(value.destinationPolicy) ||
    typeof value.destinationPolicy.baseUrl !== "string" ||
    !Array.isArray(value.destinationPolicy.allowedHosts) ||
    !Array.isArray(value.revisions)
  ) {
    return undefined;
  }
  const revisions: StoredSpecSourceRevision[] = [];
  for (const raw of value.revisions) {
    if (!isRecord(raw)) continue;
    if (
      typeof raw.revisionId !== "string" ||
      typeof raw.createdAt !== "number" ||
      typeof raw.sourceKind !== "string" ||
      typeof raw.strict !== "boolean" ||
      typeof raw.sourceHash !== "string" ||
      typeof raw.contractRevision !== "string" ||
      typeof raw.toolCount !== "number" ||
      !Array.isArray(raw.tools)
    ) {
      continue;
    }
    revisions.push({
      revisionId: raw.revisionId,
      createdAt: raw.createdAt,
      sourceKind: raw.sourceKind as DeclarativeAdminSpecSourceKind,
      ...(typeof raw.specUrl === "string" ? { specUrl: raw.specUrl } : {}),
      strict: raw.strict,
      sourceHash: raw.sourceHash,
      contractRevision: raw.contractRevision,
      toolCount: raw.toolCount,
      tools: raw.tools as DeclarativeAdminSpecToolSummary[],
      diagnostics: Array.isArray(raw.diagnostics)
        ? (raw.diagnostics as CompileDiagnostic[])
        : [],
    });
  }
  const destination = value.destinationPolicy;
  return {
    formatVersion: SOURCE_FORMAT_VERSION,
    tenantId: value.tenantId,
    contractName: value.contractName,
    destinationPolicy: {
      baseUrl: destination.baseUrl as string,
      allowedHosts: [...(destination.allowedHosts as string[])],
      ...(typeof destination.allowInsecureHttp === "boolean"
        ? { allowInsecureHttp: destination.allowInsecureHttp }
        : {}),
    },
    ...(isRecord(value.limits)
      ? { limits: value.limits as ContractLimits }
      : {}),
    createdAt:
      typeof value.createdAt === "number" ? value.createdAt : Date.now(),
    updatedAt:
      typeof value.updatedAt === "number" ? value.updatedAt : Date.now(),
    ...(typeof value.activeRevisionId === "string"
      ? { activeRevisionId: value.activeRevisionId }
      : {}),
    revisions,
  };
}

function cloneMeta(meta: StoredSpecSourceMeta): StoredSpecSourceMeta {
  return JSON.parse(JSON.stringify(meta)) as StoredSpecSourceMeta;
}

export interface SpecSourceStore {
  listSources(): Promise<readonly StoredSpecSourceMeta[]>;
  getSource(
    tenantId: string,
    contractName: string,
  ): Promise<StoredSpecSourceMeta | undefined>;
  getRevisionContent(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<string | undefined>;
  upsertRevision(input: {
    readonly tenantId: string;
    readonly contractName: string;
    readonly destinationPolicy: ContractDestinationPolicy;
    readonly limits?: ContractLimits | undefined;
    readonly revision: StoredSpecSourceRevision;
    readonly content: string;
    readonly activeRevisionId?: string | undefined;
  }): Promise<StoredSpecSourceMeta>;
  setActiveRevision(
    tenantId: string,
    contractName: string,
    revisionId: string | undefined,
  ): Promise<StoredSpecSourceMeta | undefined>;
}

export class KvSpecSourceStore implements SpecSourceStore {
  private readonly kvStore: KeyValueStore<unknown> | undefined;
  private readonly memorySources = new Map<string, StoredSpecSourceMeta>();
  private readonly memoryContents = new Map<string, string>();

  constructor(storageDriver?: StorageDriver) {
    this.kvStore = storageDriver?.getKeyValueStore<unknown>(
      SOURCE_STORE_NAMESPACE,
    );
  }

  async listSources(): Promise<readonly StoredSpecSourceMeta[]> {
    if (!this.kvStore) {
      return [...this.memorySources.values()].map(cloneMeta);
    }
    const rows = await this.kvStore.list({
      prefix: SOURCE_KEY_PREFIX,
      limit: LIST_LIMIT,
    });
    const sources: StoredSpecSourceMeta[] = [];
    for (const row of rows) {
      const parsed = parseMeta(row.value);
      if (parsed) sources.push(parsed);
    }
    return sources.sort(
      (a, b) =>
        a.updatedAt - b.updatedAt ||
        a.tenantId.localeCompare(b.tenantId) ||
        a.contractName.localeCompare(b.contractName),
    );
  }

  async getSource(
    tenantId: string,
    contractName: string,
  ): Promise<StoredSpecSourceMeta | undefined> {
    const key = sourceKey(tenantId, contractName);
    if (!this.kvStore) {
      const found = this.memorySources.get(key);
      return found ? cloneMeta(found) : undefined;
    }
    const value = await this.kvStore.get(key);
    return value === null || value === undefined ? undefined : parseMeta(value);
  }

  async getRevisionContent(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<string | undefined> {
    const key = contentKey(tenantId, contractName, revisionId);
    if (!this.kvStore) {
      return this.memoryContents.get(key);
    }
    const value = await this.kvStore.get(key);
    if (typeof value === "string") return value;
    if (isRecord(value) && typeof value.content === "string") {
      return value.content;
    }
    return undefined;
  }

  async upsertRevision(input: {
    readonly tenantId: string;
    readonly contractName: string;
    readonly destinationPolicy: ContractDestinationPolicy;
    readonly limits?: ContractLimits | undefined;
    readonly revision: StoredSpecSourceRevision;
    readonly content: string;
    readonly activeRevisionId?: string | undefined;
  }): Promise<StoredSpecSourceMeta> {
    const existing = await this.getSource(input.tenantId, input.contractName);
    const revisions = existing ? [...existing.revisions] : [];
    const index = revisions.findIndex(
      (entry) => entry.revisionId === input.revision.revisionId,
    );
    if (index >= 0) {
      revisions[index] = input.revision;
    } else {
      revisions.push(input.revision);
    }
    revisions.sort(
      (a, b) =>
        a.createdAt - b.createdAt || a.revisionId.localeCompare(b.revisionId),
    );
    const now = input.revision.createdAt;
    const next: StoredSpecSourceMeta = {
      formatVersion: SOURCE_FORMAT_VERSION,
      tenantId: input.tenantId,
      contractName: input.contractName,
      destinationPolicy: {
        baseUrl: input.destinationPolicy.baseUrl,
        allowedHosts: [...input.destinationPolicy.allowedHosts],
        ...(input.destinationPolicy.allowInsecureHttp !== undefined
          ? {
              allowInsecureHttp: input.destinationPolicy.allowInsecureHttp,
            }
          : {}),
      },
      ...(input.limits !== undefined ? { limits: { ...input.limits } } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: Math.max(now, existing?.updatedAt ?? now),
      ...(input.activeRevisionId !== undefined
        ? { activeRevisionId: input.activeRevisionId }
        : existing?.activeRevisionId !== undefined
          ? { activeRevisionId: existing.activeRevisionId }
          : {}),
      revisions,
    };
    const contentStorageKey = contentKey(
      input.tenantId,
      input.contractName,
      input.revision.revisionId,
    );
    if (this.kvStore) {
      await this.kvStore.set(contentStorageKey, { content: input.content });
      await this.kvStore.set(
        sourceKey(input.tenantId, input.contractName),
        next,
      );
    } else {
      this.memoryContents.set(contentStorageKey, input.content);
      this.memorySources.set(
        sourceKey(input.tenantId, input.contractName),
        cloneMeta(next),
      );
    }
    return next;
  }

  async setActiveRevision(
    tenantId: string,
    contractName: string,
    revisionId: string | undefined,
  ): Promise<StoredSpecSourceMeta | undefined> {
    const existing = await this.getSource(tenantId, contractName);
    if (!existing) return undefined;
    const next: StoredSpecSourceMeta = {
      ...existing,
      updatedAt: Date.now(),
      ...(revisionId === undefined ? {} : { activeRevisionId: revisionId }),
    };
    if (revisionId === undefined) {
      const { activeRevisionId: _removed, ...withoutActive } = existing;
      void _removed;
      const cleared: StoredSpecSourceMeta = {
        ...withoutActive,
        updatedAt: next.updatedAt,
      };
      if (this.kvStore) {
        await this.kvStore.set(sourceKey(tenantId, contractName), cleared);
      } else {
        this.memorySources.set(
          sourceKey(tenantId, contractName),
          cloneMeta(cleared),
        );
      }
      return cleared;
    }
    if (this.kvStore) {
      await this.kvStore.set(sourceKey(tenantId, contractName), next);
    } else {
      this.memorySources.set(
        sourceKey(tenantId, contractName),
        cloneMeta(next),
      );
    }
    return next;
  }
}
