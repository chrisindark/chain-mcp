import {
  GatewayError,
  type ActiveRevisionPointer,
  type ContractRevisionStatus,
  type RevisionKeyValueStore,
  type RevisionStore,
  type StoredContractRevision,
  type ToolSummary,
} from "./types.js";

const REVISION_KEY_PREFIX = "revisions/";
const ACTIVE_KEY_PREFIX = "active/";
const STORE_FORMAT_VERSION = 1;
const DEFAULT_LIST_LIMIT = 1_000;

const REVISION_STATUSES: readonly ContractRevisionStatus[] = [
  "candidate",
  "active",
  "disabled",
  "superseded",
  "rolled_back",
  "rejected",
];

export interface KeyValueRevisionStoreOptions {
  /** Key-value store, typically `storageDriver.getKeyValueStore(namespace)`. */
  readonly store: RevisionKeyValueStore;
  /**
   * Optional lifecycle hook invoked by `DynamicGateway.close()`. Pass the
   * storage driver's `close` when this store owns a dedicated driver.
   */
  readonly close?: (() => void | Promise<void>) | undefined;
}

function revisionKey(contractName: string, revisionId: string): string {
  return `${REVISION_KEY_PREFIX}${contractName}/${revisionId}`;
}

function activeKey(contractName: string): string {
  return `${ACTIVE_KEY_PREFIX}${contractName}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new GatewayError("REVISION_STORE_INVALID", message);
}

function parseAnnotations(
  toolName: string,
  value: unknown,
): ToolSummary["annotations"] {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    invalid(
      `Shared revision store entry for tool '${toolName}' has invalid annotations`,
    );
  }
  const { readOnlyHint, destructiveHint, idempotentHint } = value;
  if (
    typeof readOnlyHint !== "boolean" ||
    typeof destructiveHint !== "boolean" ||
    typeof idempotentHint !== "boolean"
  ) {
    invalid(
      `Shared revision store entry for tool '${toolName}' has invalid annotations`,
    );
  }
  return { readOnlyHint, destructiveHint, idempotentHint };
}

function parseTool(value: unknown): ToolSummary {
  if (!isRecord(value)) {
    invalid("Shared revision store entry contains a non-object tool summary");
  }
  if (typeof value.name !== "string" || value.name.length === 0) {
    invalid("Shared revision store entry contains a tool without a name");
  }
  if (typeof value.description !== "string") {
    invalid(
      `Shared revision store entry for tool '${value.name}' has no description`,
    );
  }
  if (!isRecord(value.inputSchema)) {
    invalid(
      `Shared revision store entry for tool '${value.name}' has no input schema`,
    );
  }
  const annotations = parseAnnotations(value.name, value.annotations);
  return {
    name: value.name,
    description: value.description,
    inputSchema: value.inputSchema as ToolSummary["inputSchema"],
    ...(annotations === undefined ? {} : { annotations }),
  };
}

function parseStoredRevision(
  value: unknown,
  tenantId: string,
  contractName: string,
): StoredContractRevision {
  if (!isRecord(value)) {
    invalid("Shared revision store entry is not an object");
  }
  if (value.formatVersion !== STORE_FORMAT_VERSION) {
    invalid(
      `Shared revision store entry has unsupported format version ${String(value.formatVersion)}`,
    );
  }
  if (
    typeof value.revisionId !== "string" ||
    value.revisionId.length === 0 ||
    typeof value.sourceHash !== "string" ||
    typeof value.createdAt !== "number" ||
    typeof value.storedAt !== "number"
  ) {
    invalid("Shared revision store entry is missing required revision fields");
  }
  if (value.tenantId !== tenantId || value.contractName !== contractName) {
    invalid(
      "Shared revision store entry does not match its tenant and contract key",
    );
  }
  const status = value.status;
  if (
    typeof status !== "string" ||
    !REVISION_STATUSES.includes(status as ContractRevisionStatus)
  ) {
    invalid(
      `Shared revision store entry has unknown status '${String(status)}'`,
    );
  }
  if (!Array.isArray(value.tools)) {
    invalid("Shared revision store entry has no tool list");
  }
  if (!isRecord(value.destinationPolicy)) {
    invalid("Shared revision store entry has no destination policy");
  }
  const destination = value.destinationPolicy;
  if (
    typeof destination.baseUrl !== "string" ||
    !Array.isArray(destination.allowedHosts) ||
    !destination.allowedHosts.every((host) => typeof host === "string") ||
    (destination.allowInsecureHttp !== undefined &&
      typeof destination.allowInsecureHttp !== "boolean")
  ) {
    invalid("Shared revision store entry has an invalid destination policy");
  }

  const authConfig = value.authConfig;
  if (authConfig !== undefined) {
    if (
      !isRecord(authConfig) ||
      (authConfig.requiredScopes !== undefined &&
        (!Array.isArray(authConfig.requiredScopes) ||
          !authConfig.requiredScopes.every(
            (scope) => typeof scope === "string",
          )))
    ) {
      invalid("Shared revision store entry has an invalid auth config");
    }
  }

  return {
    revisionId: value.revisionId,
    tenantId,
    contractName,
    sourceHash: value.sourceHash,
    createdAt: value.createdAt,
    status: status as ContractRevisionStatus,
    tools: value.tools.map(parseTool),
    destinationPolicy: {
      baseUrl: destination.baseUrl,
      allowedHosts: [...(destination.allowedHosts as string[])],
      ...(typeof destination.allowInsecureHttp === "boolean"
        ? { allowInsecureHttp: destination.allowInsecureHttp }
        : {}),
    },
    ...(authConfig !== undefined
      ? {
          authConfig: {
            ...((authConfig as Record<string, unknown>).requiredScopes !==
            undefined
              ? {
                  requiredScopes: [
                    ...((authConfig as Record<string, unknown>)
                      .requiredScopes as string[]),
                  ],
                }
              : {}),
          },
        }
      : {}),
    ...(isRecord(value.limits)
      ? { limits: value.limits as StoredContractRevision["limits"] }
      : {}),
    ...(isRecord(value.metadata) ? { metadata: value.metadata } : {}),
    storedAt: value.storedAt,
  };
}

function parseActivePointer(
  value: unknown,
  tenantId: string,
  contractName: string,
): ActiveRevisionPointer {
  if (!isRecord(value)) {
    invalid("Shared revision store active pointer is not an object");
  }
  if (
    typeof value.revisionId !== "string" ||
    value.revisionId.length === 0 ||
    typeof value.updatedAt !== "number" ||
    value.tenantId !== tenantId ||
    value.contractName !== contractName
  ) {
    invalid(
      "Shared revision store active pointer does not match its tenant and contract key",
    );
  }
  return {
    tenantId,
    contractName,
    revisionId: value.revisionId,
    updatedAt: value.updatedAt,
  };
}

function comparable(revision: StoredContractRevision): string {
  // Revision identity under the content strategy covers content and policy,
  // not local timestamps, lifecycle status, or metadata (ADR 0035). Compare
  // only the identity-bearing fields so independently bootstrapped replicas
  // can record the same revision without conflicting.
  return JSON.stringify({
    revisionId: revision.revisionId,
    tenantId: revision.tenantId,
    contractName: revision.contractName,
    sourceHash: revision.sourceHash,
    tools: revision.tools,
    destinationPolicy: revision.destinationPolicy,
    authConfig: revision.authConfig ?? null,
    limits: revision.limits ?? null,
  });
}

/**
 * `RevisionStore` over the generic key-value store from `@chainmcp/storage`.
 * Point every replica at the same namespace (PostgreSQL for a multi-host
 * fleet, SQLite for processes on one host) to share revision records and
 * active pointers.
 *
 * Keys are partitioned by the caller's `tenantId`, so one tenant cannot read
 * or overwrite another tenant's revisions.
 */
export class KeyValueRevisionStore implements RevisionStore {
  private readonly store: RevisionKeyValueStore;
  private readonly closeHook: (() => void | Promise<void>) | undefined;

  constructor(options: KeyValueRevisionStoreOptions) {
    this.store = options.store;
    this.closeHook = options.close;
  }

  public async putRevision(
    revision: StoredContractRevision,
    options?: { readonly updateLifecycle?: boolean | undefined },
  ): Promise<void> {
    const key = revisionKey(revision.contractName, revision.revisionId);
    const existing = await this.store.get(key, revision.tenantId);
    if (existing !== null && existing !== undefined) {
      const parsed = parseStoredRevision(
        existing,
        revision.tenantId,
        revision.contractName,
      );
      if (comparable(parsed) === comparable(revision)) {
        // Identity is unchanged. A different local timestamp, lifecycle status,
        // or metadata is expected across replicas, so adopt the existing record
        // (first writer wins) instead of churning it.
        if (
          options?.updateLifecycle === true &&
          parsed.status !== revision.status
        ) {
          await this.store.set(
            key,
            {
              formatVersion: STORE_FORMAT_VERSION,
              ...parsed,
              status: revision.status,
            },
            { tenantId: revision.tenantId },
          );
        }
        return;
      }
      throw new GatewayError(
        "REVISION_STORE_INVALID",
        `Revision '${revision.revisionId}' for contract '${revision.contractName}' already exists with different content. Revision records are immutable; publish new content under a new revision ID.`,
      );
    }

    await this.store.set(
      key,
      { formatVersion: STORE_FORMAT_VERSION, ...revision },
      { tenantId: revision.tenantId },
    );
  }

  public async getRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<StoredContractRevision | null> {
    const value = await this.store.get(
      revisionKey(contractName, revisionId),
      tenantId,
    );
    if (value === null || value === undefined) {
      return null;
    }
    return parseStoredRevision(value, tenantId, contractName);
  }

  public async listRevisions(
    tenantId: string,
    contractName?: string,
  ): Promise<readonly StoredContractRevision[]> {
    const prefix =
      contractName === undefined
        ? REVISION_KEY_PREFIX
        : `${REVISION_KEY_PREFIX}${contractName}/`;
    const rows = await this.store.list({
      tenantId,
      prefix,
      limit: DEFAULT_LIST_LIMIT,
    });

    const revisions: StoredContractRevision[] = [];
    for (const row of rows) {
      if (!row.key.startsWith(prefix)) continue;
      const nameFromKey = row.key
        .slice(REVISION_KEY_PREFIX.length)
        .split("/")[0];
      const entryContract = contractName ?? nameFromKey;
      if (entryContract === undefined || entryContract.length === 0) continue;
      revisions.push(parseStoredRevision(row.value, tenantId, entryContract));
    }

    return revisions.sort(
      (a, b) =>
        a.createdAt - b.createdAt || a.revisionId.localeCompare(b.revisionId),
    );
  }

  public async getActive(
    tenantId: string,
    contractName: string,
  ): Promise<ActiveRevisionPointer | null> {
    const value = await this.store.get(activeKey(contractName), tenantId);
    if (value === null || value === undefined) {
      return null;
    }
    return parseActivePointer(value, tenantId, contractName);
  }

  public async setActive(pointer: ActiveRevisionPointer): Promise<void> {
    await this.store.set(activeKey(pointer.contractName), pointer, {
      tenantId: pointer.tenantId,
    });
  }

  public async clearActive(
    tenantId: string,
    contractName: string,
  ): Promise<void> {
    await this.store.delete(activeKey(contractName), tenantId);
  }

  public async close(): Promise<void> {
    await this.closeHook?.();
  }
}
