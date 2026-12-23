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

describe("admin bundle preview, proposals, snippets, and Studio workflow", () => {
  it("previews exact bundle declarations and token cost without writing", async () => {
    const { admin, gateway } = makeAdmin();
    await seedSources(gateway);

    const preview = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/preview`, "POST", {
        body: {
          id: "agent-core",
          tools: [
            { contract: "orders", tool: "listOrders", prefix: "orders" },
            { contract: "billing", tool: "listInvoices", prefix: "billing" },
          ],
        },
      }),
    );
    expect(preview.status).toBe(200);
    const body = (await preview.json()) as {
      ok: boolean;
      toolCount: number;
      tools: Array<{
        name: string;
        sourceContract: string;
        sourceTool: string;
        inputSchema: unknown;
      }>;
      destination: { allowedHosts: string[] };
      requiredScopes: string[];
      estimatedDeclarationTokens: number;
      tokenizerId: string;
    };
    expect(body.ok).toBe(true);
    expect(body.toolCount).toBe(2);
    expect(body.tools.map((tool) => tool.name)).toEqual([
      "orders__listOrders",
      "billing__listInvoices",
    ]);
    expect(body.tools[0]).toMatchObject({
      sourceContract: "orders",
      sourceTool: "listOrders",
      inputSchema: { type: "object" },
    });
    expect(body.destination.allowedHosts).toEqual(["api.shared.example"]);
    expect(body.requiredScopes).toEqual(["billing:read", "orders:read"]);
    expect(body.estimatedDeclarationTokens).toBeGreaterThan(0);
    expect(body.tokenizerId).toBeTruthy();

    const list = await admin.handle(adminRequest(BUNDLES_PATH));
    expect(await list.json()).toMatchObject({ bundles: [], count: 0 });
  });

  it("supports HITL bundle proposals with diff, approval, and rejection", async () => {
    const { admin, gateway, audit } = makeAdmin();
    await seedSources(gateway);

    const published = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
        },
      }),
    );
    expect(published.status).toBe(201);

    const proposalResponse = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/proposals`, "POST", {
        body: {
          proposedBy: "agent-1",
          proposalReason: "Add invoices",
          tools: [
            { contract: "orders", tool: "listOrders", prefix: "orders" },
            { contract: "billing", tool: "listInvoices", prefix: "billing" },
          ],
        },
      }),
    );
    expect(proposalResponse.status).toBe(201);
    const created = (await proposalResponse.json()) as {
      proposal: {
        revisionId: string;
        status: string;
        proposedBy: string;
        proposalReason: string;
        toolCount: number;
      };
      diff: {
        changedToolsCount: number;
        toolDiffs: Array<{ toolName: string; changeType: string }>;
      };
    };
    expect(created.proposal).toMatchObject({
      status: "candidate",
      proposedBy: "agent-1",
      proposalReason: "Add invoices",
      toolCount: 2,
    });
    expect(created.diff.changedToolsCount).toBe(1);
    expect(created.diff.toolDiffs).toContainEqual(
      expect.objectContaining({
        toolName: "billing__listInvoices",
        changeType: "added",
      }),
    );

    const detailPending = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core`),
    );
    const pendingBody = (await detailPending.json()) as {
      status: string;
      toolCount: number;
      proposals: Array<{ revisionId: string }>;
    };
    expect(pendingBody.status).toBe("active");
    expect(pendingBody.toolCount).toBe(1);
    expect(pendingBody.proposals).toHaveLength(1);

    const toolsBefore = gateway
      .listTools({
        requestId: "r",
        tenantId: TENANT,
        principal: { id: "p", scopes: [] },
      })
      .filter((tool) => tool.name === "billing__listInvoices");
    expect(toolsBefore).toHaveLength(0);

    const pendingList = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/proposals`),
    );
    const pendingListBody = (await pendingList.json()) as {
      proposals: Array<{ revisionId: string }>;
      count: number;
    };
    expect(pendingListBody.count).toBe(1);
    expect(pendingListBody.proposals[0]?.revisionId).toBe(
      created.proposal.revisionId,
    );

    const globalProposals = await admin.handle(
      adminRequest("/api/v1/proposals"),
    );
    const globalBody = (await globalProposals.json()) as {
      bundleProposals: Array<{ revisionId: string }>;
      bundleProposalCount: number;
    };
    expect(globalBody.bundleProposalCount).toBe(1);
    expect(globalBody.bundleProposals[0]?.revisionId).toBe(
      created.proposal.revisionId,
    );

    const diffResponse = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/proposals/${created.proposal.revisionId}`,
      ),
    );
    expect(diffResponse.status).toBe(200);
    expect(await diffResponse.json()).toMatchObject({
      proposal: { revisionId: created.proposal.revisionId },
      diff: { proposalRevisionId: created.proposal.revisionId },
    });

    const approved = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/proposals/${created.proposal.revisionId}/approve`,
        "POST",
        { body: { comment: "looks good" } },
      ),
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({
      ok: true,
      revisionId: created.proposal.revisionId,
      status: "active",
    });

    const toolsAfter = gateway
      .listTools({
        requestId: "r",
        tenantId: TENANT,
        principal: { id: "p", scopes: [] },
      })
      .filter((tool) => tool.name === "billing__listInvoices");
    expect(toolsAfter).toHaveLength(1);

    const secondProposal = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/proposals`, "POST", {
        body: {
          proposedBy: "agent-2",
          proposalReason: "Only invoices",
          tools: [
            { contract: "billing", tool: "listInvoices", prefix: "billing" },
          ],
        },
      }),
    );
    expect(secondProposal.status).toBe(201);
    const secondBody = (await secondProposal.json()) as {
      proposal: { revisionId: string };
    };
    const rejected = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/proposals/${secondBody.proposal.revisionId}/reject`,
        "POST",
        { body: { reason: "keep orders" } },
      ),
    );
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({
      ok: true,
      status: "rejected",
    });

    const rejectedList = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/proposals`),
    );
    expect(await rejectedList.json()).toMatchObject({ count: 0 });

    const reactivateRejected = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/activate`, "POST", {
        body: { revisionId: secondBody.proposal.revisionId },
      }),
    );
    expect(reactivateRejected.status).toBe(409);

    expect(
      audit.some((event) => event.type === "admin_bundle_proposal_created"),
    ).toBe(true);
    expect(
      audit.some((event) => event.type === "admin_bundle_proposal_approved"),
    ).toBe(true);
    expect(
      audit.some((event) => event.type === "admin_bundle_proposal_rejected"),
    ).toBe(true);
  });

  it("returns editable bundle definitions, detects stale source pins, diffs revisions, and refreshes pins", async () => {
    const { admin, gateway } = makeAdmin();
    await seedSources(gateway);
    const ordersRevisionId = gateway
      .getRegistry()
      .getActiveRevision(TENANT, "orders")?.revisionId;
    expect(ordersRevisionId).toBeDefined();

    const published = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          maxTools: 10,
          tools: [
            {
              contract: "orders",
              tool: "listOrders",
              prefix: "orders",
              projection: { include: ["id", "status"] },
            },
            { contract: "billing", tool: "listInvoices", name: "invoices" },
          ],
        },
      }),
    );
    expect(published.status).toBe(201);
    const publishedBody = (await published.json()) as {
      activeRevisionId: string;
    };

    const detailRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core`),
    );
    const detail = (await detailRes.json()) as {
      maxTools: number;
      definition: {
        maxTools: number;
        tools: Array<{
          contract: string;
          tool: string;
          revisionId: string;
          name?: string;
          prefix?: string;
          projection?: unknown;
        }>;
      };
      tools: Array<{
        name: string;
        prefix?: string;
        nameOverride?: string;
        sourceRevisionId: string;
        sourceOutdated?: boolean;
        activeSourceRevisionId?: string;
      }>;
      revisions: Array<{
        revisionId: string;
        maxTools: number;
        definition: { tools: unknown[] };
      }>;
    };
    expect(detail.maxTools).toBe(10);
    expect(detail.definition.tools).toEqual([
      {
        contract: "orders",
        tool: "listOrders",
        revisionId: ordersRevisionId,
        prefix: "orders",
        projection: { include: ["id", "status"] },
      },
      {
        contract: "billing",
        tool: "listInvoices",
        revisionId: expect.stringMatching(/^rev_/),
        name: "invoices",
      },
    ]);
    expect(detail.tools[0]).toMatchObject({
      name: "orders__listOrders",
      prefix: "orders",
      sourceRevisionId: ordersRevisionId,
    });
    expect(detail.tools[0]?.nameOverride).toBeUndefined();
    expect(detail.tools[0]?.sourceOutdated).toBeUndefined();
    expect(detail.tools[1]?.nameOverride).toBe("invoices");
    expect(detail.revisions[0]).toMatchObject({
      revisionId: publishedBody.activeRevisionId,
      maxTools: 10,
    });
    expect(detail.revisions[0]?.definition.tools).toHaveLength(2);

    const updatedOrders = await gateway.publishContract({
      tenantId: TENANT,
      contractName: "orders",
      tools: [
        codeTool("listOrders", "List orders", ["orders:read"]),
        codeTool("getOrder", "Get one order", ["orders:read"]),
      ],
      destinationPolicy: {
        baseUrl: "https://api.orders.example",
        allowedHosts: ["api.orders.example", "api.shared.example"],
      },
    });
    expect(updatedOrders.revisionId).not.toBe(ordersRevisionId);

    const staleRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core`),
    );
    const staleDetail = (await staleRes.json()) as {
      tools: Array<{
        sourceContract: string;
        sourceRevisionId: string;
        sourceOutdated?: boolean;
        activeSourceRevisionId?: string;
      }>;
    };
    expect(staleDetail.tools[0]).toMatchObject({
      sourceContract: "orders",
      sourceRevisionId: ordersRevisionId,
      sourceOutdated: true,
      activeSourceRevisionId: updatedOrders.revisionId,
    });

    const refreshRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/refresh-pins`, "POST", {
        body: { revisionId: publishedBody.activeRevisionId },
      }),
    );
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as {
      changedPins: Array<{
        contract: string;
        tool: string;
        fromRevisionId: string;
        toRevisionId: string;
      }>;
      definition: { maxTools: number; tools: Array<{ revisionId: string }> };
      preview: { tools: Array<{ name: string; sourceRevisionId: string }> };
      diff: { changedToolsCount: number };
    };
    expect(refreshed.changedPins).toEqual([
      {
        contract: "orders",
        tool: "listOrders",
        fromRevisionId: ordersRevisionId,
        toRevisionId: updatedOrders.revisionId,
      },
    ]);
    expect(refreshed.definition.tools[0]?.revisionId).toBe(
      updatedOrders.revisionId,
    );
    expect(refreshed.preview.tools[0]?.sourceRevisionId).toBe(
      updatedOrders.revisionId,
    );
    expect(refreshed.diff.changedToolsCount).toBeGreaterThanOrEqual(1);

    const nextVersion = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: refreshed.definition.tools,
          maxTools: refreshed.definition.maxTools,
          autoActivate: true,
        },
      }),
    );
    expect(nextVersion.status).toBe(201);
    const nextVersionBody = (await nextVersion.json()) as {
      activeRevisionId: string;
    };
    expect(nextVersionBody.activeRevisionId).not.toBe(
      publishedBody.activeRevisionId,
    );

    const diffRes = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/diff?from=${encodeURIComponent(publishedBody.activeRevisionId)}&to=${encodeURIComponent(nextVersionBody.activeRevisionId)}`,
      ),
    );
    expect(diffRes.status).toBe(200);
    const diffBody = (await diffRes.json()) as {
      from: { revisionId: string } | null;
      to: { revisionId: string };
      diff: {
        changedToolsCount: number;
        toolDiffs: Array<{
          toolName: string;
          changeType: string;
          changes: { source?: { before: string; after: string } };
        }>;
      };
    };
    expect(diffBody.from?.revisionId).toBe(publishedBody.activeRevisionId);
    expect(diffBody.to.revisionId).toBe(nextVersionBody.activeRevisionId);
    expect(diffBody.diff.changedToolsCount).toBeGreaterThanOrEqual(1);
    expect(
      diffBody.diff.toolDiffs.find(
        (tool) => tool.toolName === "orders__listOrders",
      ),
    ).toMatchObject({
      changeType: "modified",
      changes: {
        source: {
          before: `orders.listOrders@${ordersRevisionId}`,
          after: `orders.listOrders@${updatedOrders.revisionId}`,
        },
      },
    });

    const previewDiffRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/diff`, "POST", {
        body: {
          tools: refreshed.definition.tools,
          maxTools: refreshed.definition.maxTools,
        },
      }),
    );
    expect(previewDiffRes.status).toBe(200);
    expect(await previewDiffRes.json()).toMatchObject({
      bundleId: "agent-core",
      baseRevisionId: nextVersionBody.activeRevisionId,
    });

    const finalDetail = (await (
      await admin.handle(adminRequest(`${BUNDLES_PATH}/agent-core`))
    ).json()) as {
      revisions: unknown[];
      tools: Array<{ sourceOutdated?: boolean }>;
    };
    expect(finalDetail.revisions).toHaveLength(2);
    expect(finalDetail.tools[0]?.sourceOutdated).toBeUndefined();
  });

  it("returns bundle-scoped snippets and exposes the Studio bundle workflow controls", async () => {
    const { admin, gateway } = makeAdmin({
      configPath: "/workspace/gateway.config.yaml",
    });
    await seedSources(gateway);
    await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "agent-core",
          tools: [{ contract: "orders", tool: "listOrders", prefix: "orders" }],
        },
      }),
    );

    const snippets = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/agent-core/snippets?transport=sse&sseUrl=http://127.0.0.1:3341/sse`,
      ),
    );
    expect(snippets.status).toBe(200);
    const snippetBody = (await snippets.json()) as {
      ok: boolean;
      bundleId: string;
      serverName: string;
      transport: string;
      snippets: {
        claudeDesktop: { json: { mcpServers: Record<string, unknown> } };
      };
    };
    expect(snippetBody).toMatchObject({
      ok: true,
      bundleId: "agent-core",
      serverName: "bundle-agent-core",
      transport: "sse",
    });
    expect(snippetBody.snippets.claudeDesktop.json.mcpServers).toHaveProperty(
      "bundle-agent-core",
    );

    const missingSnippets = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/missing/snippets`),
    );
    expect(missingSnippets.status).toBe(404);

    const connectRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/connect`),
    );
    expect(connectRes.status).toBe(200);
    const connection = (await connectRes.json()) as {
      ready: boolean;
      status: string;
      toolNames: string[];
      mcp: {
        url: string;
        path: string;
        transport: string;
        auth: { envVar: string };
      };
      snippets: {
        cursor: { json: { mcpServers: Record<string, { url: string }> } };
      };
      eject: { command: string };
    };
    expect(connection).toMatchObject({
      ready: true,
      status: "active",
      toolNames: ["orders__listOrders"],
      mcp: {
        url: "http://127.0.0.1:3341/mcp/tenant-a/agent-core",
        path: "/mcp/tenant-a/agent-core",
        transport: "http",
        auth: { envVar: "CHAINMCP_TOKEN" },
      },
    });
    expect(
      connection.snippets.cursor.json.mcpServers["bundle-agent-core"]?.url,
    ).toBe("http://127.0.0.1:3341/mcp/tenant-a/agent-core");
    expect(connection.eject.command).toContain("--bundle agent-core");

    const mcpTest = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/agent-core/mcp/test`, "POST"),
    );
    expect(mcpTest.status).toBe(200);
    expect(await mcpTest.json()).toMatchObject({
      ok: true,
      toolCount: 1,
      toolNames: ["orders__listOrders"],
      previewToolNames: ["orders__listOrders"],
      matchesPreview: true,
    });

    const draftPublish = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "inactive",
          autoActivate: false,
          tools: [
            { contract: "orders", tool: "listOrders", prefix: "inactive" },
          ],
        },
      }),
    );
    expect(draftPublish.status).toBe(201);
    const inactiveTest = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/inactive/mcp/test`, "POST"),
    );
    expect(inactiveTest.status).toBe(409);
    expect(await inactiveTest.json()).toMatchObject({
      error: { code: "ADMIN_BUNDLE_NOT_ACTIVE" },
    });

    const html = await admin.handle(adminRequest("/"));
    expect(html.status).toBe(200);
    const htmlText = await html.text();
    expect(htmlText).toContain("bundle-mode");
    expect(htmlText).toContain("bundle-spec-file");
    expect(htmlText).toContain("bundle-sources-list");
    expect(htmlText).toContain("bundle-inventory-search");

    const appJs = await admin.handle(adminRequest("/ui/app.js"));
    const jsText = await appJs.text();
    expect(() => new Function(jsText)).not.toThrow();
    expect(jsText).toContain("loadBundleSources");
    expect(jsText).toContain("/bundles/preview");
    expect(jsText).toContain("/snippets");
    expect(jsText).toContain("/connect");
    expect(jsText).toContain("/mcp/test");
    expect(jsText).toContain("/proposals/");
  });
});
