import { describe, expect, it } from "vitest";
import {
  createFieldProjector,
  type ToolContext,
  type ToolDefinition,
} from "@chainmcp/core";
import { DynamicGateway, readBundleDefinition } from "../src/index.js";

const TENANT = "tenant-a";

const context: ToolContext = {
  tenantId: TENANT,
  requestId: "req-1",
  principal: { id: "user-1", scopes: ["orders:read", "billing:read"] },
};

const BUNDLE_OPENAPI = `
openapi: "3.0.3"
info:
  title: "Pets API"
  version: "1.0.0"
paths:
  /pets:
    get:
      operationId: "listPets"
      summary: "List pets"
      responses:
        "200":
          description: "Pets"
    post:
      operationId: "createPet"
      summary: "Create a pet"
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
      responses:
        "201":
          description: "Created"
`;

function codeTool(
  name: string,
  execute: ToolDefinition["execute"],
  extra: Partial<ToolDefinition> = {},
): ToolDefinition {
  return {
    name,
    description: `Description for ${name}`,
    inputSchema: { type: "object", properties: {} },
    operation: {},
    ownerTenantId: TENANT,
    execute,
    ...extra,
  };
}

async function seedTwoContracts(gateway: DynamicGateway): Promise<{
  ordersCalls: () => number;
}> {
  let ordersCalls = 0;
  await gateway.publishContract({
    tenantId: TENANT,
    contractName: "orders",
    tools: [
      codeTool(
        "listOrders",
        async () => {
          ordersCalls += 1;
          return { orders: ["o-1"] };
        },
        { operation: { requiredScopes: ["orders:read"] } },
      ),
    ],
    destinationPolicy: {
      baseUrl: "https://api.orders.example",
      allowedHosts: ["api.orders.example", "api.shared.example"],
    },
    limits: { timeoutMs: 5_000, maxResponseBytes: 1_000_000 },
  });
  await gateway.publishContract({
    tenantId: TENANT,
    contractName: "billing",
    tools: [
      codeTool("listInvoices", async () => ({ invoices: ["i-1"] }), {
        operation: { requiredScopes: ["billing:read"] },
      }),
    ],
    destinationPolicy: {
      baseUrl: "https://api.billing.example",
      allowedHosts: ["api.billing.example", "api.shared.example"],
    },
    limits: { timeoutMs: 2_000, maxResponseBytes: 900_000 },
  });
  return { ordersCalls: () => ordersCalls };
}

describe("DynamicGateway.publishBundle", () => {
  it("materializes a cross-contract bundle as bundle:<id> and delegates calls", async () => {
    const gateway = new DynamicGateway({ projector: createFieldProjector() });
    const { ordersCalls } = await seedTwoContracts(gateway);

    const revision = await gateway.publishBundle({
      tenantId: TENANT,
      id: "agent-core",
      tools: [
        {
          contract: "orders",
          tool: "listOrders",
          prefix: "orders",
          description: "List the tenant's orders",
          projection: { include: ["orders"] },
        },
        { contract: "billing", tool: "listInvoices", name: "invoices" },
      ],
    });

    expect(revision.contractName).toBe("bundle:agent-core");
    expect(revision.status).toBe("active");
    expect(revision.tools.map((tool) => tool.name)).toEqual([
      "orders__listOrders",
      "invoices",
    ]);
    expect(revision.tools[0]?.description).toBe("List the tenant's orders");
    expect(revision.tools[0]?.output).toEqual({
      fields: { include: ["orders"] },
    });

    // Destination allowlists intersect; required scopes union.
    expect([...revision.destinationPolicy.allowedHosts]).toEqual([
      "api.shared.example",
    ]);
    expect(revision.destinationPolicy.baseUrl).toBe(
      "https://api.shared.example",
    );
    expect(revision.authConfig?.requiredScopes).toEqual([
      "billing:read",
      "orders:read",
    ]);
    expect(revision.limits).toEqual({
      timeoutMs: 2_000,
      maxResponseBytes: 900_000,
    });

    const definition = readBundleDefinition(revision);
    expect(definition?.bundleId).toBe("agent-core");
    expect(definition?.tools.map((tool) => tool.revisionId)).toEqual([
      expect.stringMatching(/^rev_/),
      expect.stringMatching(/^rev_/),
    ]);

    const tools = gateway.listTools(context);
    expect(tools.map((tool) => tool.name)).toContain("orders__listOrders");
    expect(tools.map((tool) => tool.name)).toContain("invoices");

    const result = await gateway.callTool("orders__listOrders", {}, context);
    expect(result).toEqual({ orders: ["o-1"] });
    expect(ordersCalls()).toBe(1);
  });

  it("fails closed on empty, oversized, colliding, nested and missing selections", async () => {
    const gateway = new DynamicGateway();
    await seedTwoContracts(gateway);

    const cases: Array<{
      name: string;
      tools: Array<{
        contract: string;
        tool: string;
        prefix?: string;
        name?: string;
      }>;
      maxTools?: number;
      code: string;
    }> = [
      { name: "empty", tools: [], code: "BUNDLE_EMPTY" },
      {
        name: "oversized",
        tools: [
          { contract: "orders", tool: "listOrders", prefix: "a" },
          { contract: "billing", tool: "listInvoices", prefix: "b" },
        ],
        maxTools: 1,
        code: "BUNDLE_TOO_LARGE",
      },
      {
        name: "missing contract",
        tools: [{ contract: "payments", tool: "pay", prefix: "p" }],
        code: "BUNDLE_SOURCE_MISSING",
      },
      {
        name: "missing tool",
        tools: [{ contract: "orders", tool: "refund", prefix: "o" }],
        code: "BUNDLE_SOURCE_MISSING",
      },
      {
        name: "duplicate names",
        tools: [
          { contract: "orders", tool: "listOrders", name: "same" },
          { contract: "billing", tool: "listInvoices", name: "same" },
        ],
        code: "TOOL_NAME_COLLISION",
      },
      {
        name: "collides with active source contract",
        tools: [{ contract: "orders", tool: "listOrders" }],
        code: "TOOL_NAME_COLLISION",
      },
      {
        name: "nested bundle",
        tools: [{ contract: "bundle:other", tool: "x", prefix: "x" }],
        code: "POLICY_VIOLATION",
      },
    ];

    for (const testCase of cases) {
      await expect(
        gateway.publishBundle({
          tenantId: TENANT,
          id: `case-${testCase.name.replace(/\s+/g, "-")}`,
          tools: testCase.tools,
          ...(testCase.maxTools !== undefined
            ? { maxTools: testCase.maxTools }
            : {}),
        }),
        testCase.name,
      ).rejects.toMatchObject({ code: testCase.code });
    }

    // Nothing was written for any rejected bundle.
    const registry = gateway.getRegistry();
    for (const contract of registry.listContracts()) {
      expect(contract.contractName.startsWith("bundle:")).toBe(false);
    }
  });

  it("fails closed when source allowlists do not intersect", async () => {
    const gateway = new DynamicGateway();
    await gateway.publishContract({
      tenantId: TENANT,
      contractName: "alpha",
      tools: [codeTool("alphaTool", async () => ({}))],
      destinationPolicy: {
        baseUrl: "https://alpha.example",
        allowedHosts: ["alpha.example"],
      },
    });
    await gateway.publishContract({
      tenantId: TENANT,
      contractName: "beta",
      tools: [codeTool("betaTool", async () => ({}))],
      destinationPolicy: {
        baseUrl: "https://beta.example",
        allowedHosts: ["beta.example"],
      },
    });

    await expect(
      gateway.publishBundle({
        tenantId: TENANT,
        id: "narrow",
        tools: [
          { contract: "alpha", tool: "alphaTool", prefix: "a" },
          { contract: "beta", tool: "betaTool", prefix: "b" },
        ],
      }),
    ).rejects.toMatchObject({ code: "DESTINATION_INVALID" });
  });

  it("rejects a cache override on mutations and accepts it on reads", async () => {
    const gateway = new DynamicGateway();
    await gateway.publishContract({
      tenantId: TENANT,
      contractName: "pets",
      source: BUNDLE_OPENAPI,
      destinationPolicy: {
        baseUrl: "https://pets.example",
        allowedHosts: ["pets.example"],
      },
    });

    await expect(
      gateway.publishBundle({
        tenantId: TENANT,
        id: "cached-write",
        tools: [
          {
            contract: "pets",
            tool: "createPet",
            prefix: "pets",
            cache: { ttlSeconds: 60 },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "POLICY_VIOLATION" });

    const readBundle = await gateway.publishBundle({
      tenantId: TENANT,
      id: "cached-read",
      tools: [
        {
          contract: "pets",
          tool: "listPets",
          prefix: "pets",
          cache: { ttlSeconds: 60 },
        },
      ],
    });
    expect(readBundle.tools[0]?.cache).toEqual({ ttlSeconds: 60 });
  });

  it("pins source revisions, disappears on disable and restores on rollback", async () => {
    const gateway = new DynamicGateway();
    await seedTwoContracts(gateway);

    const first = await gateway.publishBundle({
      tenantId: TENANT,
      id: "agent-core",
      tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
    });
    const second = await gateway.publishBundle({
      tenantId: TENANT,
      id: "agent-core",
      tools: [
        {
          contract: "orders",
          tool: "listOrders",
          prefix: "orders",
          description: "Second version",
        },
      ],
    });
    expect(second.revisionId).not.toBe(first.revisionId);

    await gateway.disableContract(TENANT, "bundle:agent-core");
    expect(gateway.listTools(context).map((tool) => tool.name)).not.toContain(
      "orders__listOrders",
    );
    await expect(
      gateway.callTool("orders__listOrders", {}, context),
    ).rejects.toMatchObject({ code: "TOOL_NOT_FOUND" });

    const restored = await gateway.rollbackContract(
      TENANT,
      "bundle:agent-core",
      first.revisionId,
    );
    expect(restored.revisionId).toBe(first.revisionId);
    const tools = gateway.listTools(context);
    expect(tools.map((tool) => tool.name)).toContain("orders__listOrders");
    expect(
      tools.find((tool) => tool.name === "orders__listOrders")?.description,
    ).toBe("Description for listOrders");

    // The source contract moving on does not change the pinned bundle.
    const orders = gateway.getRegistry().getActiveRevision(TENANT, "orders");
    expect(readBundleDefinition(first)?.tools[0]?.revisionId).toBe(
      orders?.revisionId,
    );
  });

  it("requires a shared store to use content revision ids without changing bundle behavior", async () => {
    const gateway = new DynamicGateway({ revisionIds: "content" });
    await seedTwoContracts(gateway);

    const first = await gateway.publishBundle({
      tenantId: TENANT,
      id: "stable",
      tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
    });
    const second = await gateway.publishBundle({
      tenantId: TENANT,
      id: "stable",
      tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
    });
    expect(second.revisionId).toBe(first.revisionId);
  });

  it("rejects a candidate bundle proposal without activating and persists rejection", async () => {
    const gateway = new DynamicGateway();
    await seedTwoContracts(gateway);

    const candidate = await gateway.publishBundle({
      tenantId: TENANT,
      id: "agent-core",
      autoActivate: false,
      tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
      metadata: { proposal: { proposedBy: "agent-1", createdAt: 1 } },
    });
    expect(candidate.status).toBe("candidate");
    expect(candidate.metadata).toMatchObject({
      proposal: { proposedBy: "agent-1", createdAt: 1 },
    });
    expect(readBundleDefinition(candidate)?.tools[0]?.name).toBe(
      "orders__listOrders",
    );
    expect(gateway.listTools(context).map((t) => t.name)).not.toContain(
      "orders__listOrders",
    );

    const rejected = await gateway.rejectRevision(
      TENANT,
      "bundle:agent-core",
      candidate.revisionId,
    );
    expect(rejected.status).toBe("rejected");
    expect(
      gateway.getRegistry().getRevision(candidate.revisionId)?.status,
    ).toBe("rejected");

    await expect(
      gateway.activateRevision(
        TENANT,
        "bundle:agent-core",
        candidate.revisionId,
      ),
    ).rejects.toMatchObject({ code: "INVALID_REVISION_STATE" });
    await expect(
      gateway.rollbackContract(
        TENANT,
        "bundle:agent-core",
        candidate.revisionId,
      ),
    ).rejects.toMatchObject({ code: "INVALID_REVISION_STATE" });
  });
});
