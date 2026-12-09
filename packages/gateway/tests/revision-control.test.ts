import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@chainmcp/storage";

import {
  activateStoredRevision,
  disableStoredRevision,
  GatewayError,
  KeyValueRevisionStore,
  rollbackStoredRevision,
  type StoredContractRevision,
} from "../src/index.js";

const TENANT = "tenant-control";
const NAMESPACE = "control_test_revisions";

function storedRevision(
  overrides: Partial<StoredContractRevision> = {},
): StoredContractRevision {
  return {
    revisionId: "rev_0000000000000001",
    tenantId: TENANT,
    contractName: "petstore",
    sourceHash: "source-1",
    createdAt: 1_700_000_000_000,
    status: "candidate",
    tools: [
      {
        name: "getPet",
        description: "Get a pet",
        inputSchema: { type: "object" },
      },
    ],
    destinationPolicy: {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
      allowInsecureHttp: false,
    },
    storedAt: 1_700_000_000_100,
    ...overrides,
  };
}

async function expectGatewayError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe("shared revision control", () => {
  let storage: MemoryStorageDriver;
  let store: KeyValueRevisionStore;

  beforeEach(async () => {
    storage = new MemoryStorageDriver();
    await storage.init();
    store = new KeyValueRevisionStore({
      store: storage.getKeyValueStore(NAMESPACE),
    });
  });

  afterEach(async () => {
    await storage.close();
  });

  it("activates a candidate and supersedes the previous active revision", async () => {
    const first = storedRevision({ status: "active" });
    const second = storedRevision({
      revisionId: "rev_0000000000000002",
      sourceHash: "source-2",
      createdAt: 1_700_000_000_200,
    });
    await store.putRevision(first);
    await store.putRevision(second);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: first.revisionId,
      updatedAt: 1,
    });

    const result = await activateStoredRevision(store, {
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: second.revisionId,
      now: () => 42,
    });

    expect(result.revision.status).toBe("active");
    expect(result.previousRevision?.status).toBe("superseded");
    expect(
      (await store.getRevision(TENANT, "petstore", second.revisionId))?.status,
    ).toBe("active");
    expect(
      (await store.getRevision(TENANT, "petstore", first.revisionId))?.status,
    ).toBe("superseded");
    expect(await store.getActive(TENANT, "petstore")).toEqual({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: second.revisionId,
      updatedAt: 42,
    });
  });

  it("treats activating the active revision as idempotent", async () => {
    const active = storedRevision({ status: "active" });
    await store.putRevision(active);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
      updatedAt: 1,
    });

    const result = await activateStoredRevision(store, {
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
    });

    expect(result.revision.revisionId).toBe(active.revisionId);
    expect(result.previousRevision).toBeUndefined();
    expect((await store.getActive(TENANT, "petstore"))?.updatedAt).toBe(1);
  });

  it("rolls back to an earlier revision and marks the current one rolled_back", async () => {
    const first = storedRevision({ status: "superseded" });
    const second = storedRevision({
      revisionId: "rev_0000000000000002",
      sourceHash: "source-2",
      createdAt: 1_700_000_000_200,
      status: "active",
    });
    await store.putRevision(first);
    await store.putRevision(second);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: second.revisionId,
      updatedAt: 1,
    });

    const result = await rollbackStoredRevision(store, {
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: first.revisionId,
    });

    expect(result.revision.status).toBe("active");
    expect(result.previousRevision?.status).toBe("rolled_back");
    expect(
      (await store.getRevision(TENANT, "petstore", first.revisionId))?.status,
    ).toBe("active");
    expect(
      (await store.getRevision(TENANT, "petstore", second.revisionId))?.status,
    ).toBe("rolled_back");
    expect((await store.getActive(TENANT, "petstore"))?.revisionId).toBe(
      first.revisionId,
    );
  });

  it("rejects rolling back to the already active revision", async () => {
    const active = storedRevision({ status: "active" });
    await store.putRevision(active);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
      updatedAt: 1,
    });

    await expectGatewayError(
      rollbackStoredRevision(store, {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: active.revisionId,
      }),
      "INVALID_REVISION_STATE",
    );
  });

  it("rejects unknown revisions without changing the active pointer", async () => {
    const active = storedRevision({ status: "active" });
    await store.putRevision(active);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
      updatedAt: 1,
    });

    await expectGatewayError(
      activateStoredRevision(store, {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: "rev_missing",
      }),
      "REVISION_NOT_FOUND",
    );
    expect((await store.getActive(TENANT, "petstore"))?.revisionId).toBe(
      active.revisionId,
    );
  });

  it("rejects a tool-name collision with another active contract", async () => {
    const other = storedRevision({
      revisionId: "rev_0000000000000003",
      contractName: "other",
      status: "active",
      tools: [
        {
          name: "sharedTool",
          description: "Owned by another contract",
          inputSchema: { type: "object" },
        },
      ],
    });
    const candidate = storedRevision({
      revisionId: "rev_0000000000000004",
      status: "candidate",
      tools: [
        {
          name: "sharedTool",
          description: "Would collide",
          inputSchema: { type: "object" },
        },
      ],
    });
    await store.putRevision(other);
    await store.setActive({
      tenantId: TENANT,
      contractName: "other",
      revisionId: other.revisionId,
      updatedAt: 1,
    });
    await store.putRevision(candidate);

    await expectGatewayError(
      activateStoredRevision(store, {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: candidate.revisionId,
      }),
      "REVISION_CONFLICT",
    );
    expect(await store.getActive(TENANT, "petstore")).toBeNull();
    expect(
      (await store.getRevision(TENANT, "petstore", candidate.revisionId))
        ?.status,
    ).toBe("candidate");
  });

  it("does not expose revisions across tenants", async () => {
    const revision = storedRevision();
    await store.putRevision(revision);

    await expectGatewayError(
      activateStoredRevision(store, {
        tenantId: "tenant-other",
        contractName: "petstore",
        revisionId: revision.revisionId,
      }),
      "REVISION_NOT_FOUND",
    );
  });

  it("disables the active revision and clears the shared pointer", async () => {
    const active = storedRevision({ status: "active" });
    await store.putRevision(active);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
      updatedAt: 1,
    });

    const result = await disableStoredRevision(store, {
      tenantId: TENANT,
      contractName: "petstore",
    });

    expect(result.revision.revisionId).toBe(active.revisionId);
    expect(result.revision.status).toBe("disabled");
    expect(
      (await store.getRevision(TENANT, "petstore", active.revisionId))?.status,
    ).toBe("disabled");
    expect(await store.getActive(TENANT, "petstore")).toBeNull();
  });

  it("rejects disabling a contract with no active pointer", async () => {
    const candidate = storedRevision({ status: "candidate" });
    await store.putRevision(candidate);

    await expectGatewayError(
      disableStoredRevision(store, {
        tenantId: TENANT,
        contractName: "petstore",
      }),
      "CONTRACT_NOT_FOUND",
    );
    expect(
      (await store.getRevision(TENANT, "petstore", candidate.revisionId))
        ?.status,
    ).toBe("candidate");
  });

  it("propagates a store failure instead of reporting a partial success", async () => {
    const active = storedRevision({ status: "active" });
    const candidate = storedRevision({
      revisionId: "rev_0000000000000005",
      createdAt: 1_700_000_000_500,
    });
    await store.putRevision(active);
    await store.putRevision(candidate);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: active.revisionId,
      updatedAt: 1,
    });

    const failure = new GatewayError(
      "REVISION_STORE_UNAVAILABLE",
      "store offline",
    );
    const failing: typeof store = Object.create(store);
    failing.setActive = async () => {
      throw failure;
    };

    await expect(
      activateStoredRevision(failing, {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: candidate.revisionId,
      }),
    ).rejects.toBe(failure);
  });
});
