import {
  GatewayError,
  type ContractRevisionStatus,
  type RevisionStore,
  type StoredContractRevision,
} from "./types.js";

export interface StoredRevisionTransitionOptions {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly now?: (() => number) | undefined;
}

export interface StoredRevisionTransitionResult {
  readonly revision: StoredContractRevision;
  readonly previousRevision?: StoredContractRevision | undefined;
}

export interface StoredRevisionDisableOptions {
  readonly tenantId: string;
  readonly contractName: string;
}

function assertIdentifier(value: string, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `${label} must be a non-empty string`,
    );
  }
}

async function loadTargetRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
): Promise<StoredContractRevision> {
  const target = await store.getRevision(
    options.tenantId,
    options.contractName,
    options.revisionId,
  );
  if (!target) {
    throw new GatewayError(
      "REVISION_NOT_FOUND",
      `Revision '${options.revisionId}' for tenant '${options.tenantId}' and contract '${options.contractName}' was not found`,
    );
  }
  return target;
}

/**
 * Refuses a transition whose tool names collide with another currently active
 * contract of the same tenant. This mirrors `ContractRegistry` so an operator
 * command cannot create a state the runtime would reject.
 */
async function assertNoToolCollisions(
  store: RevisionStore,
  tenantId: string,
  contractName: string,
  target: StoredContractRevision,
): Promise<void> {
  const all = await store.listRevisions(tenantId);
  const contracts = new Set(
    all
      .map((revision) => revision.contractName)
      .filter((name) => name !== contractName),
  );
  const activeToolNames = new Map<string, string>();

  for (const otherContract of contracts) {
    const active = await store.getActive(tenantId, otherContract);
    if (!active) continue;
    const activeRevision = await store.getRevision(
      tenantId,
      otherContract,
      active.revisionId,
    );
    if (!activeRevision) {
      throw new GatewayError(
        "REVISION_STORE_INVALID",
        `Active revision '${active.revisionId}' for contract '${otherContract}' has no stored record`,
      );
    }
    for (const tool of activeRevision.tools) {
      activeToolNames.set(tool.name, otherContract);
    }
  }

  for (const tool of target.tools) {
    const conflictingContract = activeToolNames.get(tool.name);
    if (conflictingContract) {
      throw new GatewayError(
        "REVISION_CONFLICT",
        `Tool name '${tool.name}' conflicts with active tool from contract '${conflictingContract}' for tenant '${tenantId}'`,
      );
    }
  }
}

async function transitionStoredRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
  action: "activate" | "rollback",
): Promise<StoredRevisionTransitionResult> {
  assertIdentifier(options.tenantId, "tenantId");
  assertIdentifier(options.contractName, "contractName");
  assertIdentifier(options.revisionId, "revisionId");

  const target = await loadTargetRevision(store, options);
  const current = await store.getActive(options.tenantId, options.contractName);

  if (current?.revisionId === options.revisionId) {
    if (action === "activate") {
      return { revision: target };
    }
    throw new GatewayError(
      "INVALID_REVISION_STATE",
      `Target revision '${options.revisionId}' is already the active revision for contract '${options.contractName}'`,
    );
  }

  let previousRevision: StoredContractRevision | undefined;
  if (current) {
    const previous = await store.getRevision(
      options.tenantId,
      options.contractName,
      current.revisionId,
    );
    if (!previous) {
      throw new GatewayError(
        "REVISION_STORE_INVALID",
        `Active revision '${current.revisionId}' for contract '${options.contractName}' has no stored record`,
      );
    }
    previousRevision = {
      ...previous,
      status: action === "activate" ? "superseded" : "rolled_back",
    };
  }

  await assertNoToolCollisions(
    store,
    options.tenantId,
    options.contractName,
    target,
  );

  const activeTarget: StoredContractRevision = {
    ...target,
    status: "active" satisfies ContractRevisionStatus,
  };

  // Write lifecycle records first, then the active pointer. The pointer is
  // authoritative for replicas, so a partial failure never advertises a
  // revision whose history was not recorded.
  await store.putRevision(activeTarget, { updateLifecycle: true });
  if (previousRevision) {
    await store.putRevision(previousRevision, { updateLifecycle: true });
  }
  await store.setActive({
    tenantId: options.tenantId,
    contractName: options.contractName,
    revisionId: activeTarget.revisionId,
    updatedAt: options.now ? options.now() : Date.now(),
  });

  return {
    revision: activeTarget,
    ...(previousRevision ? { previousRevision } : {}),
  };
}

/** Activates a persisted revision and makes it the shared active pointer. */
export async function activateStoredRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
): Promise<StoredRevisionTransitionResult> {
  return transitionStoredRevision(store, options, "activate");
}

/** Rolls a contract back to an earlier persisted revision. */
export async function rollbackStoredRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
): Promise<StoredRevisionTransitionResult> {
  return transitionStoredRevision(store, options, "rollback");
}

/**
 * Disables the contract's active revision and clears the shared active
 * pointer. Replicas deactivate the contract on their next sync. Mirrors
 * `DynamicGateway.disableContract`, so an operator cannot create a state the
 * runtime would reject.
 */
export async function disableStoredRevision(
  store: RevisionStore,
  options: StoredRevisionDisableOptions,
): Promise<StoredRevisionTransitionResult> {
  assertIdentifier(options.tenantId, "tenantId");
  assertIdentifier(options.contractName, "contractName");

  const current = await store.getActive(options.tenantId, options.contractName);
  if (!current) {
    throw new GatewayError(
      "CONTRACT_NOT_FOUND",
      `No active revision found for tenant '${options.tenantId}' and contract '${options.contractName}' to disable`,
    );
  }

  const active = await store.getRevision(
    options.tenantId,
    options.contractName,
    current.revisionId,
  );
  if (!active) {
    throw new GatewayError(
      "REVISION_STORE_INVALID",
      `Active revision '${current.revisionId}' for contract '${options.contractName}' has no stored record`,
    );
  }

  const disabledRevision: StoredContractRevision = {
    ...active,
    status: "disabled" satisfies ContractRevisionStatus,
  };

  // Record the lifecycle transition before clearing the pointer so a partial
  // failure never leaves an unrecorded disable advertised to replicas.
  await store.putRevision(disabledRevision, { updateLifecycle: true });
  await store.clearActive(options.tenantId, options.contractName);

  return { revision: disabledRevision };
}
