import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "@chainmcp/core";
import { MemoryStorageDriver, type KeyValueStore } from "@chainmcp/storage";

import {
  disableStoredRevision,
  DynamicGateway,
  GatewayError,
  KeyValueRevisionStore,
  type RevisionStore,
  rollbackStoredRevision,
  type StoredContractRevision,
} from "../src/index.js";

const TENANT = "tenant-shared";
const NAMESPACE = "test_revisions";

async function waitFor(
  predicate: () => boolean,
  message: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

function tool(
  name: string,
  label: string,
  tenantId: string = TENANT,
): ToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
    operation: {},
    ownerTenantId: tenantId,
    execute: async () => ({ label }),
  };
}

function storedRevision(
  overrides: Partial<StoredContractRevision> = {},
): StoredContractRevision {
  return {
    revisionId: "rev_0123456789abcdef",
    tenantId: TENANT,
    contractName: "petstore",
    sourceHash: "abc123",
    createdAt: 1_700_000_000_000,
    status: "active",
    tools: [
      {
        name: "getPet",
        description: "Get a pet",
        inputSchema: { type: "object" },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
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

describe("KeyValueRevisionStore", () => {
  let storage: MemoryStorageDriver;
  let kv: KeyValueStore<unknown>;
  let store: KeyValueRevisionStore;

  beforeEach(async () => {
    storage = new MemoryStorageDriver();
    await storage.init();
    kv = storage.getKeyValueStore(NAMESPACE);
    store = new KeyValueRevisionStore({ store: kv });
  });

  afterEach(async () => {
    await storage.close();
  });

  it("round-trips revision records and active pointers per tenant", async () => {
    const revision = storedRevision();
    await store.putRevision(revision);
    await store.setActive({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: revision.revisionId,
      updatedAt: 1_700_000_000_200,
    });

    expect(
      await store.getRevision(TENANT, "petstore", revision.revisionId),
    ).toEqual(revision);
    expect(await store.getActive(TENANT, "petstore")).toEqual({
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: revision.revisionId,
      updatedAt: 1_700_000_000_200,
    });
    expect(await store.listRevisions(TENANT, "petstore")).toHaveLength(1);
    expect(await store.listRevisions(TENANT)).toHaveLength(1);

    // Other tenants cannot read this tenant's records.
    expect(
      await store.getRevision("tenant-other", "petstore", revision.revisionId),
    ).toBeNull();
    expect(await store.listRevisions("tenant-other")).toHaveLength(0);

    await store.clearActive(TENANT, "petstore");
    expect(await store.getActive(TENANT, "petstore")).toBeNull();
  });

  it("keeps revision records immutable", async () => {
    await store.putRevision(storedRevision());

    await expect(
      store.putRevision(
        storedRevision({
          tools: [
            {
              name: "getPet",
              description: "Changed",
              inputSchema: { type: "object" },
            },
          ],
        }),
      ),
    ).rejects.toThrowError(/immutable/);

    // Re-writing the same record is a no-op.
    await expect(store.putRevision(storedRevision())).resolves.toBeUndefined();
  });

  it("rejects malformed records instead of serving them", async () => {
    await kv.set(
      "revisions/petstore/rev_bad",
      { formatVersion: 99 },
      {
        tenantId: TENANT,
      },
    );
    await expect(
      store.getRevision(TENANT, "petstore", "rev_bad"),
    ).rejects.toThrowError(GatewayError);
  });
});

describe("DynamicGateway shared revision registry", () => {
  let storage: MemoryStorageDriver;
  let kv: KeyValueStore<unknown>;

  beforeEach(async () => {
    storage = new MemoryStorageDriver();
    await storage.init();
    kv = storage.getKeyValueStore(NAMESPACE);
  });

  afterEach(async () => {
    await storage.close();
  });

  function newGateway(): DynamicGateway {
    return new DynamicGateway({
      revisionIds: "content",
      revisionStore: new KeyValueRevisionStore({ store: kv }),
    });
  }

  it("requires content-addressed revision IDs", () => {
    expect(
      () =>
        new DynamicGateway({
          revisionStore: new KeyValueRevisionStore({ store: kv }),
        }),
    ).toThrowError(/requires revisionIds: "content"/);
  });

  it("persists revision records and active pointers on publication", async () => {
    const gateway = newGateway();
    const revision = await gateway.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPet", "first")],
      destinationPolicy: {
        baseUrl: "https://api.example.com",
        allowedHosts: ["api.example.com"],
      },
      authConfig: {
        requiredScopes: ["pets:read"],
        credentialProvider: {
          resolveCredential: async () => ({
            type: "http",
            scheme: "bearer",
            token: "secret-token",
          }),
        },
      },
    });

    const store = new KeyValueRevisionStore({ store: kv });
    const persisted = await store.getRevision(
      TENANT,
      "petstore",
      revision.revisionId,
    );
    expect(persisted?.tools.map((entry) => entry.name)).toEqual(["getPet"]);
    expect(persisted?.authConfig).toEqual({ requiredScopes: ["pets:read"] });
    expect(await store.getActive(TENANT, "petstore")).toMatchObject({
      revisionId: revision.revisionId,
    });

    const raw = JSON.stringify(await kv.list({ tenantId: TENANT }));
    expect(raw).not.toContain("credentialProvider");

    await gateway.close();
  });

  it("reconciles rollback and disable across replicas", async () => {
    const first = newGateway();
    const second = newGateway();
    const policy = {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
    };

    // Both replicas publish identical v1 then v2 content and converge on the
    // same content-addressed revision IDs.
    const firstV1 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "first")],
      destinationPolicy: policy,
    });
    const secondV1 = await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "second")],
      destinationPolicy: policy,
    });
    expect(secondV1.revisionId).toBe(firstV1.revisionId);

    const firstV2 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "first")],
      destinationPolicy: policy,
    });
    const secondV2 = await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "second")],
      destinationPolicy: policy,
    });
    expect(secondV2.revisionId).toBe(firstV2.revisionId);
    expect(
      await new KeyValueRevisionStore({ store: kv }).listRevisions(
        TENANT,
        "petstore",
      ),
    ).toHaveLength(2);

    await first.rollbackContract(TENANT, "petstore", firstV1.revisionId);
    const rollbackSync = await second.syncRevisions();
    expect(rollbackSync.activated).toEqual([
      {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: firstV1.revisionId,
      },
    ]);
    expect(rollbackSync.errors).toHaveLength(0);
    expect(
      second.getRegistry().getActiveRevision(TENANT, "petstore")?.revisionId,
    ).toBe(firstV1.revisionId);

    const context = {
      requestId: "request-1",
      tenantId: TENANT,
      principal: { id: "user-1", scopes: [] },
    };
    expect(second.listTools(context).map((entry) => entry.name)).toEqual([
      "getPetV1",
    ]);

    await first.disableContract(TENANT, "petstore");
    const disableSync = await second.syncRevisions();
    expect(disableSync.deactivated).toEqual([
      {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: firstV1.revisionId,
      },
    ]);
    expect(
      second.getRegistry().getActiveRevision(TENANT, "petstore"),
    ).toBeUndefined();
    expect(second.listTools(context)).toHaveLength(0);

    await first.close();
    await second.close();
  });

  it("converges on pointers written by an out-of-band operator", async () => {
    const first = newGateway();
    const second = newGateway();
    const policy = {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
    };
    const context = {
      requestId: "request-1",
      tenantId: TENANT,
      principal: { id: "user-1", scopes: [] },
    };

    const firstV1 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "first")],
      destinationPolicy: policy,
    });
    await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "second")],
      destinationPolicy: policy,
    });
    await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "first")],
      destinationPolicy: policy,
    });
    await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "second")],
      destinationPolicy: policy,
    });

    // The CLI writes through its own store handle with no gateway in the
    // process, so no replica learns about the change until it syncs.
    const operator = new KeyValueRevisionStore({ store: kv });
    await rollbackStoredRevision(operator, {
      tenantId: TENANT,
      contractName: "petstore",
      revisionId: firstV1.revisionId,
    });

    for (const replica of [first, second]) {
      const sync = await replica.syncRevisions();
      expect(sync.errors).toEqual([]);
      expect(sync.activated).toEqual([
        {
          tenantId: TENANT,
          contractName: "petstore",
          revisionId: firstV1.revisionId,
        },
      ]);
      expect(
        replica.getRegistry().getActiveRevision(TENANT, "petstore")?.revisionId,
      ).toBe(firstV1.revisionId);
      expect(replica.listTools(context).map((entry) => entry.name)).toEqual([
        "getPetV1",
      ]);
    }

    await disableStoredRevision(operator, {
      tenantId: TENANT,
      contractName: "petstore",
    });

    for (const replica of [first, second]) {
      const sync = await replica.syncRevisions();
      expect(sync.errors).toEqual([]);
      expect(sync.deactivated).toEqual([
        {
          tenantId: TENANT,
          contractName: "petstore",
          revisionId: firstV1.revisionId,
        },
      ]);
      expect(
        replica.getRegistry().getActiveRevision(TENANT, "petstore"),
      ).toBeUndefined();
      expect(replica.listTools(context)).toHaveLength(0);
    }

    await first.close();
    await second.close();
  });

  it("converges on the configured sync interval", async () => {
    const first = newGateway();
    const second = new DynamicGateway({
      revisionIds: "content",
      revisionStore: new KeyValueRevisionStore({ store: kv }),
      revisionSyncIntervalMs: 10,
    });
    const policy = {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
    };
    const context = {
      requestId: "request-1",
      tenantId: TENANT,
      principal: { id: "user-1", scopes: [] },
    };

    const v1 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "first")],
      destinationPolicy: policy,
    });
    await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "second")],
      destinationPolicy: policy,
    });
    await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "first")],
      destinationPolicy: policy,
    });
    await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "second")],
      destinationPolicy: policy,
    });

    await first.rollbackContract(TENANT, "petstore", v1.revisionId);

    // No manual sync: the polling timer is the only thing that can converge.
    await waitFor(
      () =>
        second.getRegistry().getActiveRevision(TENANT, "petstore")
          ?.revisionId === v1.revisionId,
      "the polling replica never picked up the shared rollback",
    );
    expect(second.listTools(context).map((entry) => entry.name)).toEqual([
      "getPetV1",
    ]);

    await first.close();
    await second.close();
  });

  it("keeps serving when a periodic sync cannot reach the store", async () => {
    const delegate = new KeyValueRevisionStore({ store: kv });
    let failing = false;
    const store: RevisionStore = {
      putRevision: (revision, options) =>
        delegate.putRevision(revision, options),
      getRevision: (tenantId, contractName, revisionId) =>
        delegate.getRevision(tenantId, contractName, revisionId),
      listRevisions: (tenantId, contractName) =>
        delegate.listRevisions(tenantId, contractName),
      getActive: (tenantId, contractName) => {
        if (failing) return Promise.reject(new Error("store offline"));
        return delegate.getActive(tenantId, contractName);
      },
      setActive: (pointer) => delegate.setActive(pointer),
      clearActive: (tenantId, contractName) =>
        delegate.clearActive(tenantId, contractName),
    };
    const gateway = new DynamicGateway({
      revisionIds: "content",
      revisionStore: store,
      revisionSyncIntervalMs: 10,
    });

    await gateway.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPet", "first")],
      destinationPolicy: {
        baseUrl: "https://api.example.com",
        allowedHosts: ["api.example.com"],
      },
    });
    failing = true;

    // Several timer ticks run with the store down; none may reject into an
    // unhandled rejection or disturb the tools the replica already serves.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const sync = await gateway.syncRevisions();
    expect(sync.errors.map((entry) => entry.message)).toEqual([
      "store offline",
    ]);
    expect(
      gateway.listTools({
        requestId: "request-1",
        tenantId: TENANT,
        principal: { id: "user-1", scopes: [] },
      }),
    ).toHaveLength(1);

    await gateway.close();
  });

  it("reports active revisions this replica never published", async () => {
    const first = newGateway();
    const second = newGateway();
    const policy = {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
    };

    const v1 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "first")],
      destinationPolicy: policy,
    });
    await second.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV1", "second")],
      destinationPolicy: policy,
    });
    const v2 = await first.publishContract({
      tenantId: TENANT,
      contractName: "petstore",
      tools: [tool("getPetV2", "first")],
      destinationPolicy: policy,
    });

    const result = await second.syncRevisions();
    expect(result.missing).toEqual([
      {
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: v2.revisionId,
      },
    ]);
    expect(
      second.getRegistry().getActiveRevision(TENANT, "petstore")?.revisionId,
    ).toBe(v1.revisionId);

    await first.close();
    await second.close();
  });

  it("throws when syncing without a shared store", async () => {
    const gateway = new DynamicGateway({ revisionIds: "content" });
    await expect(gateway.syncRevisions()).rejects.toThrowError(
      /requires a shared revision store/,
    );
    await gateway.close();
  });
});
