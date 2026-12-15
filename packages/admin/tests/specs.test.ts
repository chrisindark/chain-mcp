import * as http from "node:http";
import type { AddressInfo } from "node:net";

import { compileOpenApi } from "@chainmcp/compiler";
import { describe, expect, it } from "vitest";
import {
  ADMIN_TOKEN,
  SCOPED_TOKEN,
  adminRequest,
  makeAdmin,
  makeBinding,
} from "./fixtures.js";

const TENANT = "tenant-a";
const SPECS_PATH = `/api/v1/tenants/${TENANT}/specs`;

const USERS_SPEC = `openapi: "3.0.3"
info:
  title: "Users API"
  version: "1.0.0"
paths:
  /users:
    get:
      operationId: "listUsers"
      summary: "List users"
      responses:
        "200":
          description: "Users"
  /users/{userId}:
    get:
      operationId: "getUser"
      summary: "Get one user"
      parameters:
        - name: "userId"
          in: "path"
          required: true
          schema:
            type: "string"
      responses:
        "200":
          description: "User"
`;

const ORDERS_SPEC = `openapi: "3.0.3"
info:
  title: "Orders API"
  version: "1.0.0"
paths:
  /orders:
    get:
      operationId: "listOrders"
      summary: "List orders"
      responses:
        "200":
          description: "Orders"
`;

const CALLBACKS_SPEC = `openapi: "3.0.3"
info:
  title: "Callbacks API"
  version: "1.0.0"
paths:
  /items:
    post:
      operationId: "createItem"
      summary: "Create one item"
      callbacks:
        onEvent:
          "{$request.body#/url}":
            post:
              responses:
                "200":
                  description: "Callback accepted"
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
                url:
                  type: string
      responses:
        "201":
          description: "Created"
`;

describe("admin spec intake route", () => {
  it("compiles pasted content strictly and records a draft revision", async () => {
    const { admin, gateway, audit } = makeAdmin();

    const response = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: { contract: "users", content: USERS_SPEC },
      }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      ok: boolean;
      tenantId: string;
      contractName: string;
      revisionId: string;
      gatewayRevisionId: string;
      status: string;
      source: { kind: string };
      sourceHash: string;
      toolCount: number;
      tools: Array<{
        name: string;
        method: string;
        path: string;
        readOnly: boolean;
        requiredScopes: string[];
      }>;
      diagnostics: unknown[];
      destination: { baseUrl: string; allowedHosts: string[] };
    };
    expect(body).toMatchObject({
      ok: true,
      tenantId: TENANT,
      contractName: "users",
      status: "draft",
      source: { kind: "content" },
      toolCount: 2,
      destination: {
        baseUrl: "https://api.example.com",
        allowedHosts: ["api.example.com"],
      },
    });
    expect(body.revisionId).toMatch(/^rev_/);
    expect(body.gatewayRevisionId).toBe(body.revisionId);
    expect(body.sourceHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(
      body.tools.map((tool) => [
        tool.name,
        tool.method,
        tool.path,
        tool.readOnly,
      ]),
    ).toEqual([
      ["listUsers", "get", "/users", true],
      ["getUser", "get", "/users/{userId}", true],
    ]);
    expect(body.tools.every((tool) => tool.requiredScopes.length === 0)).toBe(
      true,
    );

    const registry = gateway.getRegistry();
    const revisions = registry.listRevisions(TENANT, "users");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.revisionId).toBe(body.revisionId);
    expect(revisions[0]?.status).toBe("candidate");
    expect(registry.getActiveRevision(TENANT, "users")).toBeUndefined();
    expect(revisions[0]?.metadata?.source).toBe("spec_intake");
    expect(revisions[0]?.metadata?.toolSummaries).toHaveLength(2);
    expect(revisions[0]?.metadata?.operationMethods).toEqual({
      listUsers: "get",
      getUser: "get",
    });
    expect(
      gateway.listTools({
        tenantId: TENANT,
        requestId: "req-1",
        principal: { id: "operator", scopes: [] },
      }),
    ).toHaveLength(0);

    expect(audit.some((event) => event.type === "admin_spec_intake")).toBe(
      true,
    );
    for (const event of audit) {
      expect(JSON.stringify(event)).not.toContain(ADMIN_TOKEN);
    }
  });

  it("returns strict diagnostics verbatim without writing, and supports explicit permissive mode", async () => {
    const { admin, gateway } = makeAdmin();
    const expected = compileOpenApi(CALLBACKS_SPEC, { strict: true });

    const rejected = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: { contract: "users", content: CALLBACKS_SPEC },
      }),
    );
    expect(rejected.status).toBe(422);
    const rejectedBody = (await rejected.json()) as {
      error: { code: string };
      diagnostics: unknown[];
    };
    expect(rejectedBody.error.code).toBe("ADMIN_SPEC_INVALID");
    expect(rejectedBody.diagnostics).toEqual(expected.diagnostics);
    expect(gateway.getRegistry().listRevisions(TENANT, "users")).toHaveLength(
      0,
    );

    const permissive = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: {
          contract: "users",
          content: CALLBACKS_SPEC,
          strict: false,
        },
      }),
    );
    expect(permissive.status).toBe(201);
    const permissiveBody = (await permissive.json()) as {
      status: string;
      toolCount: number;
      diagnostics: Array<{ severity: string; code: string }>;
    };
    expect(permissiveBody.status).toBe("draft");
    expect(permissiveBody.toolCount).toBe(1);
    expect(permissiveBody.diagnostics).toEqual(
      compileOpenApi(CALLBACKS_SPEC, { strict: false }).diagnostics,
    );
    expect(
      permissiveBody.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "warning" &&
          diagnostic.code === "OPERATION_INVALID",
      ),
    ).toBe(false);
    expect(permissiveBody.diagnostics.length).toBeGreaterThan(0);
    const revisions = gateway.getRegistry().listRevisions(TENANT, "users");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.status).toBe("candidate");
  });

  it("accepts multipart file uploads", async () => {
    const { admin, gateway } = makeAdmin();
    const form = new FormData();
    form.set("contract", "users");
    form.set(
      "file",
      new File([USERS_SPEC], "users.yaml", { type: "application/yaml" }),
    );
    const request = new Request(`http://127.0.0.1:3341${SPECS_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      body: form,
    });

    const response = await admin.handle(request);
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      source: { kind: string };
      toolCount: number;
    };
    expect(body.source).toEqual({ kind: "upload" });
    expect(body.toolCount).toBe(2);
    expect(
      gateway.getRegistry().listRevisions(TENANT, "users")[0]?.status,
    ).toBe("candidate");
  });

  it("fetches URL specs only from the binding destination policy", async () => {
    const specServer = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/yaml" });
      response.end(USERS_SPEC);
    });
    await new Promise<void>((resolve) => {
      specServer.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = specServer.address() as AddressInfo;
    const allowedUrl = `http://127.0.0.1:${port}/users.yaml`;
    try {
      const binding = makeBinding({
        destinationPolicy: {
          baseUrl: `http://127.0.0.1:${port}`,
          allowedHosts: ["127.0.0.1"],
          allowInsecureHttp: true,
        },
      });
      const { admin, gateway } = makeAdmin({ contracts: [binding] });

      const blocked = await admin.handle(
        adminRequest(SPECS_PATH, "POST", {
          body: {
            contract: "users",
            url: `http://127.0.0.2:${port}/users.yaml`,
          },
        }),
      );
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toMatchObject({
        error: { code: "ADMIN_SPEC_FETCH_FAILED" },
      });
      expect(gateway.getRegistry().listRevisions(TENANT, "users")).toHaveLength(
        0,
      );

      const allowed = await admin.handle(
        adminRequest(SPECS_PATH, "POST", {
          body: { contract: "users", url: allowedUrl },
        }),
      );
      expect(allowed.status).toBe(201);
      const body = (await allowed.json()) as {
        source: { kind: string; url: string };
        toolCount: number;
      };
      expect(body.source).toEqual({ kind: "url", url: allowedUrl });
      expect(body.toolCount).toBe(2);
      expect(
        gateway.getRegistry().listRevisions(TENANT, "users")[0]?.metadata
          ?.specUrl,
      ).toBe(allowedUrl);
    } finally {
      await new Promise<void>((resolve) => specServer.close(() => resolve()));
    }
  });

  it("supports publishing a bundle from two uploaded draft specs", async () => {
    const sharedDestination = {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
    };
    const { admin, gateway } = makeAdmin({
      contracts: [
        makeBinding({ destinationPolicy: sharedDestination }),
        makeBinding({
          contractName: "orders",
          destinationPolicy: sharedDestination,
        }),
      ],
    });

    const usersResponse = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: { contract: "users", content: USERS_SPEC },
      }),
    );
    expect(usersResponse.status).toBe(201);
    const users = (await usersResponse.json()) as { revisionId: string };
    const ordersResponse = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: { contract: "orders", content: ORDERS_SPEC },
      }),
    );
    expect(ordersResponse.status).toBe(201);
    const orders = (await ordersResponse.json()) as { revisionId: string };

    const bundleResponse = await admin.handle(
      adminRequest(`/api/v1/tenants/${TENANT}/bundles`, "POST", {
        body: {
          id: "agent-core",
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: users.revisionId,
              prefix: "users",
            },
            {
              contract: "orders",
              tool: "listOrders",
              revisionId: orders.revisionId,
              prefix: "orders",
            },
          ],
        },
      }),
    );
    expect(bundleResponse.status).toBe(201);
    const bundle = (await bundleResponse.json()) as {
      status: string;
      tools: Array<{ name: string; sourceRevisionId: string }>;
    };
    expect(bundle.status).toBe("active");
    expect(bundle.tools.map((tool) => tool.name)).toEqual([
      "users__listUsers",
      "orders__listOrders",
    ]);
    expect(bundle.tools.map((tool) => tool.sourceRevisionId)).toEqual([
      users.revisionId,
      orders.revisionId,
    ]);
    const listed = gateway.listTools({
      tenantId: TENANT,
      requestId: "req-1",
      principal: { id: "operator", scopes: [] },
    });
    expect(listed.map((tool) => tool.name)).toEqual([
      "users__listUsers",
      "orders__listOrders",
    ]);
  });

  it("enforces tenant scope and request validation", async () => {
    const { admin, gateway } = makeAdmin();

    const forbidden = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        token: SCOPED_TOKEN,
        body: { contract: "users", content: USERS_SPEC },
      }),
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      error: { code: "ADMIN_TENANT_FORBIDDEN" },
    });

    const unknownContract = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: { contract: "payments", content: USERS_SPEC },
      }),
    );
    expect(unknownContract.status).toBe(404);
    expect(await unknownContract.json()).toMatchObject({
      error: { code: "ADMIN_CONTRACT_UNKNOWN" },
    });

    const both = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        body: {
          contract: "users",
          content: USERS_SPEC,
          url: "https://x.example",
        },
      }),
    );
    expect(both.status).toBe(400);

    const wrongType = await admin.handle(
      adminRequest(SPECS_PATH, "POST", {
        contentType: "text/plain",
        rawBody: USERS_SPEC,
      }),
    );
    expect(wrongType.status).toBe(415);
    expect(await wrongType.json()).toMatchObject({
      error: { code: "ADMIN_MEDIA_TYPE_UNSUPPORTED" },
    });

    const method = await admin.handle(adminRequest(SPECS_PATH));
    expect(method.status).toBe(405);
    expect(await method.json()).toMatchObject({
      error: { code: "ADMIN_METHOD_NOT_ALLOWED" },
    });
    expect(gateway.getRegistry().listRevisions(TENANT, "users")).toHaveLength(
      0,
    );
  });
});
