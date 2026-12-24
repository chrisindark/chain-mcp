import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@chainmcp/storage";

import { adminRequest, makeAdmin } from "./fixtures.js";
import type { DeclarativeAdminBundleExporter } from "../src/index.js";

const TENANT = "tenant-a";
const BUNDLES_PATH = `/api/v1/tenants/${TENANT}/bundles`;
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Users API", version: "1.0.0" },
  paths: {
    "/users": {
      get: {
        operationId: "listUsers",
        summary: "List users",
        responses: { "200": { description: "Users" } },
      },
    },
  },
});

describe("bundle self-hosted export API", () => {
  it("returns a zip response and passes persisted sources/definition to the exporter", async () => {
    const storageDriver = new MemoryStorageDriver();
    await storageDriver.init();
    let captured: unknown;
    const exporter: DeclarativeAdminBundleExporter = async (input) => {
      captured = input;
      return {
        fileName: "chainmcp-custom.zip",
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      };
    };
    const { admin } = makeAdmin({
      contracts: [],
      storageDriver,
      bundleExporter: exporter,
    });
    const intake = await admin.handle(
      adminRequest(`/api/v1/tenants/${TENANT}/specs`, "POST", {
        body: {
          contract: "users",
          content: SPEC,
          baseUrl: "https://api.example.com",
          activate: true,
        },
      }),
    );
    expect(intake.status).toBe(201);
    const intakeBody = (await intake.json()) as { revisionId: string };

    const publish = await admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "core",
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: intakeBody.revisionId,
              prefix: "users",
            },
          ],
        },
      }),
    );
    expect(publish.status).toBe(201);
    const publishBody = (await publish.json()) as {
      activeRevisionId: string;
    };

    const connect = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/core/connect`),
    );
    expect(connect.status).toBe(200);
    const connection = (await connect.json()) as {
      export: { path: string; downloadUrl: string; defaultTransport: string };
      selfHosted: {
        baseUrlPlaceholder: string;
        envVar: string;
        snippets: {
          cursor: { json: { mcpServers: Record<string, { url: string }> } };
        };
      };
    };
    expect(connection.export).toMatchObject({
      path: `/api/v1/tenants/${TENANT}/bundles/core/export`,
      downloadUrl: `http://127.0.0.1:3341/api/v1/tenants/${TENANT}/bundles/core/export`,
      defaultTransport: "http",
    });
    expect(connection.selfHosted).toMatchObject({
      baseUrlPlaceholder: "https://<your-domain>/mcp",
      envVar: "CHAINMCP_TOKEN",
    });
    expect(
      connection.selfHosted.snippets.cursor.json.mcpServers["bundle-core"]?.url,
    ).toBe("https://<your-domain>/mcp");

    const exportRes = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/core/export?transport=stdio`),
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toBe("application/zip");
    expect(exportRes.headers.get("content-disposition")).toBe(
      'attachment; filename="chainmcp-custom.zip"',
    );
    expect(new Uint8Array(await exportRes.arrayBuffer())).toEqual(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    );

    expect(captured).toMatchObject({
      tenantId: TENANT,
      bundleId: "core",
      bundleRevisionId: publishBody.activeRevisionId,
      contractName: "bundle:core",
      transport: "stdio",
      origin: "http://127.0.0.1:3341",
      toolNames: ["users__listUsers"],
      requiredScopes: [],
      definition: {
        maxTools: 40,
        tools: [
          {
            contract: "users",
            tool: "listUsers",
            revisionId: intakeBody.revisionId,
            prefix: "users",
          },
        ],
      },
      destinationPolicy: {
        baseUrl: "https://api.example.com",
        allowedHosts: ["api.example.com"],
      },
      sources: [
        {
          contractName: "users",
          revisionId: intakeBody.revisionId,
          specContent: SPEC,
          strict: true,
          destinationPolicy: {
            baseUrl: "https://api.example.com",
            allowedHosts: ["api.example.com"],
          },
        },
      ],
    });

    const explicitRevision = await admin.handle(
      adminRequest(
        `${BUNDLES_PATH}/core/export?revision=${encodeURIComponent(publishBody.activeRevisionId)}`,
      ),
    );
    expect(explicitRevision.status).toBe(200);
    expect(captured).toMatchObject({ transport: "http" });

    const missingRevision = await admin.handle(
      adminRequest(`${BUNDLES_PATH}/core/export?revision=rev_missing`),
    );
    expect(missingRevision.status).toBe(404);
    expect(await missingRevision.json()).toMatchObject({
      error: { code: "ADMIN_REVISION_UNKNOWN" },
    });
  });

  it("fails closed when export is unavailable or a source spec is not persisted", async () => {
    const noExporter = makeAdmin({ contracts: [] });
    const unavailable = await noExporter.admin.handle(
      adminRequest(`${BUNDLES_PATH}/missing/export`),
    );
    expect(unavailable.status).toBe(404);

    const storageDriver = new MemoryStorageDriver();
    await storageDriver.init();
    const stub = makeAdmin({
      contracts: [],
      storageDriver,
      bundleExporter: async () => ({
        fileName: "x.zip",
        bytes: new Uint8Array([0]),
      }),
    });
    await stub.gateway.publishContract({
      tenantId: TENANT,
      contractName: "code",
      tools: [
        {
          name: "listCode",
          description: "Code tool",
          inputSchema: { type: "object", properties: {} },
          operation: {},
          ownerTenantId: TENANT,
          execute: async () => ({ ok: true }),
        },
      ],
      destinationPolicy: {
        baseUrl: "https://api.code.example",
        allowedHosts: ["api.code.example"],
      },
    });
    const publish = await stub.admin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "code-bundle",
          tools: [
            {
              contract: "code",
              tool: "listCode",
              prefix: "code",
            },
          ],
        },
      }),
    );
    expect(publish.status).toBe(201);
    const exportRes = await stub.admin.handle(
      adminRequest(`${BUNDLES_PATH}/code-bundle/export`),
    );
    expect(exportRes.status).toBe(409);
    expect(await exportRes.json()).toMatchObject({
      error: { code: "ADMIN_BUNDLE_EXPORT_FAILED" },
    });

    const noExporterAdmin = makeAdmin({ contracts: [] }).admin;
    const noExporterSource = await noExporterAdmin.handle(
      adminRequest(`/api/v1/tenants/${TENANT}/specs`, "POST", {
        body: {
          contract: "users",
          content: SPEC,
          baseUrl: "https://api.example.com",
          activate: true,
        },
      }),
    );
    expect(noExporterSource.status).toBe(201);
    const sourceBody = (await noExporterSource.json()) as {
      revisionId: string;
    };
    const codePublish = await noExporterAdmin.handle(
      adminRequest(BUNDLES_PATH, "POST", {
        body: {
          id: "core",
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: sourceBody.revisionId,
              prefix: "users",
            },
          ],
        },
      }),
    );
    expect(codePublish.status).toBe(201);
    const notConfigured = await noExporterAdmin.handle(
      adminRequest(`${BUNDLES_PATH}/core/export`),
    );
    expect(notConfigured.status).toBe(501);
    expect(await notConfigured.json()).toMatchObject({
      error: { code: "ADMIN_BUNDLE_EXPORT_UNAVAILABLE" },
    });
  });
});
