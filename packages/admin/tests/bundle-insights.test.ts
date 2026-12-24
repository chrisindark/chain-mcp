import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@chainmcp/core";
import { MemoryStorageDriver } from "@chainmcp/storage";
import { SCOPED_TOKEN, adminRequest, makeAdmin } from "./fixtures.js";

const TENANT = "tenant-a";
const BUNDLES_PATH = `/api/v1/tenants/${TENANT}/bundles`;
const NOW = Date.now();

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

async function seedSources(
  gateway: ReturnType<typeof makeAdmin>["gateway"],
): Promise<void> {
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

describe("bundle metrics and next-version insights", () => {
  it("attributes release telemetry, reports unused tools and suggestions, and compares revisions", async () => {
    const storageDriver = new MemoryStorageDriver();
    await storageDriver.init();
    const { admin, gateway } = makeAdmin({
      contracts: [],
      storageDriver,
    });
    await seedSources(gateway);

    const publishV1 = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: [
            { contract: "orders", tool: "listOrders", prefix: "orders" },
            { contract: "billing", tool: "listInvoices", name: "invoices" },
          ],
        },
      }),
    );
    expect(publishV1.status).toBe(201);
    const v1Body = (await publishV1.json()) as { activeRevisionId: string };
    const v1 = v1Body.activeRevisionId;

    const ring = storageDriver.getTelemetryRingBuffer();
    await ring.pushBatch([
      {
        id: "evt-1",
        timestamp: NOW - 3_000,
        tenantId: TENANT,
        toolName: "orders__listOrders",
        contractName: "bundle:agent-core",
        contractRevision: v1,
        bundleId: "agent-core",
        durationMs: 120,
        isError: false,
        cached: false,
        tokenCount: 1_000,
        metadata: { observedKeys: ["id", "debug", "trace"] },
      },
      {
        id: "evt-2",
        timestamp: NOW - 2_000,
        tenantId: TENANT,
        toolName: "orders__listOrders",
        contractName: "bundle:agent-core",
        contractRevision: v1,
        bundleId: "agent-core",
        durationMs: 180,
        isError: true,
        errorCode: "UPSTREAM_FAILURE",
        cached: false,
        tokenCount: 1_200,
        metadata: { observedKeys: ["id", "debug", "trace"] },
      },
      {
        id: "evt-other-tenant",
        timestamp: NOW - 1_000,
        tenantId: "tenant-b",
        toolName: "orders__listOrders",
        contractName: "bundle:agent-core",
        contractRevision: v1,
        bundleId: "agent-core",
        durationMs: 50,
        isError: false,
        cached: false,
        tokenCount: 9_999,
      },
    ]);

    const metricsRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/metrics?windowMs=3600000`),
    );
    expect(metricsRes.status).toBe(200);
    const metrics = (await metricsRes.json()) as {
      revisionId: string;
      summary: {
        totalRequests: number;
        totalErrors: number;
        totalTokens: number;
        cached: boolean;
      };
      byTool: Array<{
        toolName: string;
        requests: number;
        errors: number;
        tokens: number;
      }>;
      unusedTools: string[];
      lastUsedByTool: Record<string, number>;
    };
    expect(metrics).toMatchObject({
      revisionId: v1,
      summary: {
        totalRequests: 2,
        totalErrors: 1,
        totalTokens: 2_200,
      },
      unusedTools: ["invoices"],
    });
    expect(metrics.byTool).toEqual([
      expect.objectContaining({
        toolName: "orders__listOrders",
        requests: 2,
        errors: 1,
        tokens: 2_200,
      }),
    ]);
    expect(metrics.lastUsedByTool["orders__listOrders"]).toBe(NOW - 2_000);

    const insightsRes = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/insights?windowMs=3600000&revision=${encodeURIComponent(v1)}`,
      ),
    );
    expect(insightsRes.status).toBe(200);
    const insights = (await insightsRes.json()) as {
      revisionId: string;
      unusedTools: string[];
      suggestions: Array<{
        kind: string;
        toolName: string;
        apply?: Record<string, unknown>;
      }>;
      baseDefinition: {
        maxTools: number;
        tools: Array<Record<string, unknown>>;
      };
      candidateDefinition: {
        maxTools: number;
        tools: Array<Record<string, unknown>>;
      };
      candidatePreview: { tools: Array<{ name: string }> };
      diff: { changedToolsCount: number };
      diagnostics: { summary: { totalHints: number } };
    };
    expect(insights.revisionId).toBe(v1);
    expect(insights.unusedTools).toEqual(["invoices"]);
    expect(insights.suggestions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "remove_unused_tool",
          toolName: "invoices",
          apply: { action: "remove_tool" },
        }),
        expect.objectContaining({
          kind: "configure_projection",
          toolName: "orders__listOrders",
          apply: expect.objectContaining({
            action: "set_projection",
          }),
        }),
      ]),
    );
    expect(insights.baseDefinition.tools).toHaveLength(2);
    expect(insights.candidateDefinition.tools).toHaveLength(1);
    expect(insights.candidateDefinition.tools[0]).toMatchObject({
      contract: "orders",
      tool: "listOrders",
      projection: { exclude: ["debug", "trace"] },
    });
    expect(insights.candidatePreview.tools.map((tool) => tool.name)).toEqual([
      "orders__listOrders",
    ]);
    expect(insights.diff.changedToolsCount).toBeGreaterThanOrEqual(1);
    expect(insights.diagnostics.summary.totalHints).toBeGreaterThanOrEqual(1);

    const publishV2 = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: insights.candidateDefinition.tools,
          maxTools: insights.candidateDefinition.maxTools,
          autoActivate: true,
        },
      }),
    );
    expect(publishV2.status).toBe(201);
    const v2Body = (await publishV2.json()) as { activeRevisionId: string };
    const v2 = v2Body.activeRevisionId;
    expect(v2).not.toBe(v1);

    await ring.pushBatch([
      {
        id: "evt-v2",
        timestamp: NOW - 500,
        tenantId: TENANT,
        toolName: "orders__listOrders",
        contractName: "bundle:agent-core",
        contractRevision: v2,
        bundleId: "agent-core",
        durationMs: 70,
        isError: false,
        cached: true,
        tokenCount: 400,
      },
    ]);

    const v1Events = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/telemetry?revision=${encodeURIComponent(v1)}`,
      ),
    );
    expect(v1Events.status).toBe(200);
    const v1EventsBody = (await v1Events.json()) as {
      revisionId: string;
      count: number;
      events: Array<{
        toolName: string;
        contractName: string;
        contractRevision: string;
        bundleId: string;
      }>;
    };
    expect(v1EventsBody.revisionId).toBe(v1);
    expect(v1EventsBody.count).toBe(2);
    expect(v1EventsBody.events[0]).toMatchObject({
      toolName: "orders__listOrders",
      contractName: "bundle:agent-core",
      contractRevision: v1,
      bundleId: "agent-core",
    });

    const v2Events = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/telemetry?revision=${encodeURIComponent(v2)}`,
      ),
    );
    expect(v2Events.status).toBe(200);
    expect(await v2Events.json()).toMatchObject({ count: 1 });

    const compareRes = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/compare?from=${encodeURIComponent(v1)}&to=${encodeURIComponent(v2)}&windowMs=3600000`,
      ),
    );
    expect(compareRes.status).toBe(200);
    const compare = (await compareRes.json()) as {
      fromRevisionId: string;
      toRevisionId: string;
      from: {
        toolCount: number;
        summary: { totalRequests: number; totalTokens: number };
      };
      to: {
        toolCount: number;
        summary: { totalRequests: number; totalTokens: number };
      };
      delta: { requests: number; totalTokens: number };
      byTool: Array<{
        toolName: string;
        from: { requests: number } | null;
        to: { requests: number } | null;
        delta: { requests: number; tokens: number };
      }>;
    };
    expect(compare).toMatchObject({
      fromRevisionId: v1,
      toRevisionId: v2,
      from: {
        toolCount: 2,
        summary: { totalRequests: 2, totalTokens: 2_200 },
      },
      to: {
        toolCount: 1,
        summary: { totalRequests: 1, totalTokens: 400 },
      },
      delta: { requests: -1, totalTokens: -1_800 },
    });
    expect(compare.byTool).toEqual([
      expect.objectContaining({
        toolName: "orders__listOrders",
        from: expect.objectContaining({ requests: 2 }),
        to: expect.objectContaining({ requests: 1 }),
        delta: expect.objectContaining({ requests: -1, tokens: -1_800 }),
      }),
    ]);

    const forbidden = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/metrics`, "GET", {
        token: SCOPED_TOKEN,
      }),
    );
    expect(forbidden.status).toBe(403);

    const htmlResponse = await admin.handle(adminRequest("/"));
    expect(htmlResponse.status).toBe(200);
    const html = await htmlResponse.text();
    expect(html).toContain('id="bundle-insights-window"');
    expect(html).toContain('id="bundle-insights"');
    const appJsResponse = await admin.handle(adminRequest("/ui/app.js"));
    const appJs = await appJsResponse.text();
    expect(() => new Function(appJs)).not.toThrow();
    expect(appJs).toContain("/insights");
    expect(appJs).toContain("/compare");
    expect(appJs).toContain("renderBundleInsights");
  });
});
