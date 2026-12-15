import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@chainmcp/core";
import {
  ADMIN_TOKEN,
  SCOPED_TOKEN,
  adminRequest,
  makeAdmin,
} from "./fixtures.js";

const TENANT = "tenant-a";
const BUNDLES_PATH = `/api/v1/tenants/${TENANT}/bundles`;

function codeTool(
  name: string,
  description = `Description for ${name}`,
  requiredScopes: readonly string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: "object", properties: {} },
    operation: requiredScopes.length > 0 ? { requiredScopes } : {},
    ownerTenantId: TENANT,
    execute: async () => ({ ok: true }),
  };
}

async function seedSources(gateway: ReturnType<typeof makeAdmin>["gateway"]) {
  await gateway.publishContract({
    tenantId: TENANT,
    contractName: "orders",
    tools: [codeTool("listOrders", "List orders", ["orders:read"])],
    destinationPolicy: {
      baseUrl: "https://api.orders.example",
      allowedHosts: ["api.orders.example", "api.shared.example"],
    },
  });
  await gateway.publishContract({
    tenantId: TENANT,
    contractName: "billing",
    tools: [codeTool("listInvoices", "List invoices", ["billing:read"])],
    destinationPolicy: {
      baseUrl: "https://api.billing.example",
      allowedHosts: ["api.billing.example", "api.shared.example"],
    },
  });
}

describe("admin bundle routes", () => {
  it("publishes, lists and reads a cross-contract bundle", async () => {
    const { admin, gateway, audit } = makeAdmin();
    await seedSources(gateway);

    const published = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: [
            {
              contract: "orders",
              tool: "listOrders",
              prefix: "orders",
              description: "List the tenant's orders",
            },
            { contract: "billing", tool: "listInvoices", name: "invoices" },
          ],
        },
      }),
    );
    expect(published.status).toBe(201);
    const body = (await published.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: "agent-core",
      tenantId: TENANT,
      contractName: "bundle:agent-core",
      status: "active",
      toolCount: 2,
    });
    expect(
      (body.tools as Array<{ name: string; description: string }>).map(
        (tool) => [tool.name, tool.description],
      ),
    ).toEqual([
      ["orders__listOrders", "List the tenant's orders"],
      ["invoices", "List invoices"],
    ]);
    expect(body.destination).toEqual({
      baseUrl: "https://api.shared.example",
      allowedHosts: ["api.shared.example"],
    });
    expect(body.requiredScopes).toEqual(["billing:read", "orders:read"]);

    const list = await admin.handle(adminRequest(BUNDLES_PATH));
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { bundles: unknown[]; count: number };
    expect(listed.count).toBe(1);
    expect((listed.bundles[0] as { id: string }).id).toBe("agent-core");

    const detail = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core`),
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      revisions: Array<{ revisionId: string; sourceRevisionIds: string[] }>;
    };
    expect(detailBody.revisions).toHaveLength(1);
    expect(detailBody.revisions[0]?.sourceRevisionIds).toHaveLength(2);
    expect(detailBody.revisions[0]?.sourceRevisionIds[0]).toMatch(/^rev_/);

    expect(audit.some((event) => event.type === "admin_bundle_publish")).toBe(
      true,
    );
    // Bundle output never echos bearer tokens.
    for (const event of audit) {
      expect(JSON.stringify(event)).not.toContain(ADMIN_TOKEN);
    }
  });

  it("enforces tenant scope and input validation", async () => {
    const { admin, gateway } = makeAdmin();
    await seedSources(gateway);

    const forbidden = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        token: SCOPED_TOKEN,
        body: {
          id: "agent-core",
          tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
        },
      }),
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      error: { code: "ADMIN_TENANT_FORBIDDEN" },
    });

    const invalid = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", { body: { id: "x", tools: "nope" } }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { code: "ADMIN_REQUEST_INVALID" },
    });

    const unknown = await admin.handle(adminRequest(`${BUNDLES_PATH}/missing`));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({
      error: { code: "ADMIN_BUNDLE_UNKNOWN" },
    });
  });

  it("rejects invalid selections without writing a bundle", async () => {
    const { admin, gateway } = makeAdmin();
    await seedSources(gateway);

    const cases: Array<{ body: unknown; status: number; code: string }> = [
      {
        body: { id: "empty", tools: [] },
        status: 409,
        code: "ADMIN_PUBLISH_CONFLICT",
      },
      {
        body: {
          id: "too-large",
          maxTools: 1,
          tools: [
            { contract: "orders", tool: "listOrders", prefix: "o" },
            { contract: "billing", tool: "listInvoices", prefix: "b" },
          ],
        },
        status: 409,
        code: "ADMIN_PUBLISH_CONFLICT",
      },
      {
        body: {
          id: "collision",
          tools: [{ contract: "orders", tool: "listOrders" }],
        },
        status: 409,
        code: "ADMIN_PUBLISH_CONFLICT",
      },
      {
        body: {
          id: "missing-source",
          tools: [{ contract: "payments", tool: "pay", prefix: "p" }],
        },
        status: 404,
        code: "ADMIN_PUBLISH_FAILED",
      },
    ];

    for (const testCase of cases) {
      const response = await admin.handle(
        adminRequest(BUNDLES_PATH, "POST", { body: testCase.body }),
      );
      expect(response.status, JSON.stringify(testCase.body)).toBe(
        testCase.status,
      );
      const payload = (await response.json()) as {
        error: { code: string; message: string };
      };
      expect(payload.error.code).toBe(testCase.code);
    }

    const list = await admin.handle(adminRequest(BUNDLES_PATH));
    expect(await list.json()).toMatchObject({ bundles: [], count: 0 });
  });

  it("supports draft publish, activate, disable and rollback", async () => {
    const { admin, gateway, audit } = makeAdmin();
    await seedSources(gateway);
    const ordersTool = {
      contract: "orders",
      tool: "listOrders",
      prefix: "orders",
    };

    const draft = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: { id: "agent-core", tools: [ordersTool], autoActivate: false },
      }),
    );
    expect(draft.status).toBe(201);
    const draftBody = (await draft.json()) as {
      status: string;
      activeRevisionId?: string;
      latestRevisionId: string;
      revisions: Array<{ revisionId: string }>;
    };
    expect(draftBody.status).toBe("draft");
    expect(draftBody.activeRevisionId).toBeUndefined();
    const firstRevision = draftBody.latestRevisionId;
    expect(firstRevision).toMatch(/^rev_/);

    const active = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/activate`, "POST", {
        body: { revisionId: firstRevision },
      }),
    );
    expect(active.status).toBe(200);
    expect((await active.json()) as { status: string }).toMatchObject({
      status: "active",
      activeRevisionId: firstRevision,
    });

    const second = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: [
            {
              ...ordersTool,
              description: "Second version of the tool",
            },
          ],
        },
      }),
    );
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ status: "active" });

    const rolledBack = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/rollback`, "POST", {
        body: { revisionId: firstRevision },
      }),
    );
    expect(rolledBack.status).toBe(200);
    const rolledBackBody = (await rolledBack.json()) as {
      activeRevisionId: string;
      tools: Array<{ name: string; description: string }>;
    };
    expect(rolledBackBody.activeRevisionId).toBe(firstRevision);
    expect(rolledBackBody.tools[0]?.description).toBe("List orders");

    const disabled = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/disable`, "POST"),
    );
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ status: "disabled" });
    const listTools = gateway.listTools({
      tenantId: TENANT,
      requestId: "req-1",
      principal: { id: "operator", scopes: ["orders:read"] },
    });
    expect(listTools.map((tool) => tool.name)).not.toContain(
      "orders__listOrders",
    );

    const auditTypes = new Set([
      "admin_bundle_publish",
      "admin_bundle_activate",
      "admin_bundle_rollback",
      "admin_bundle_disable",
    ]);
    const observed = new Set(audit.map((event) => event.type));
    for (const type of auditTypes) {
      expect(observed.has(type as never), type).toBe(true);
    }
  });
});
