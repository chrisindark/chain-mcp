import { createHash } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { parseConfig, resolveConfigSecrets } from "@chainmcp/config";
import { parse as parseYaml } from "yaml";

import { runCli } from "../src/cli.js";
import {
  studioCommand,
  syncConfigToolCuration,
  type StudioCommandResult,
} from "../src/commands/studio.js";
import { readZipEntries } from "./support/zip.js";

const activeStudios: StudioCommandResult[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const studio of activeStudios.splice(0)) {
    if (studio.close) {
      await studio.close();
    }
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("M13-1: chainmcp studio command", () => {
  it("launches Web Studio on loopback with in-memory storage fallback", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    expect(result.ok).toBe(true);
    expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(result.storageDriver).toBe("memory");
    expect(result.token).toBeDefined();
    expect(result.token!.length).toBeGreaterThanOrEqual(16);

    // 1. Verify HTML console
    const pageRes = await fetch(`${result.url}/`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain("ChainMcp Web Studio");
    expect(html).toContain("Declarative tool admin");

    // 2. Verify /api/v1/status endpoint for UI initialization
    const statusRes = await fetch(`${result.url}/api/v1/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson).toMatchObject({
      status: "ok",
      service: "chainmcp-studio",
      storage: {
        connected: true,
        driver: "memory",
      },
    });

    // 3. Verify /api/v1/telemetry endpoint with generated bearer token
    const telemRes = await fetch(`${result.url}/api/v1/telemetry`, {
      headers: { authorization: `Bearer ${result.token}` },
    });
    expect(telemRes.status).toBe(200);
    const telemJson = await telemRes.json();
    expect(telemJson).toMatchObject({ events: [] });
  });

  it("launches Web Studio with SQLite WAL storage configuration", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-sqlite-"));
    tempDirs.push(dir);
    const sqlitePath = join(dir, "studio-storage.db");

    const configContent = `
version: 1
name: studio-sqlite-test
security:
  allowedUpstreamHosts:
    - api.example.com
storage:
  enabled: true
  driver: sqlite
  path: ${sqlitePath}
`;
    const configPath = join(dir, "chainmcp.config.yaml");
    await writeFile(configPath, configContent, "utf8");

    const result = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    expect(result.ok).toBe(true);
    expect(result.storageDriver).toBe("sqlite");
    expect(result.storagePath).toBe(sqlitePath);

    const statusRes = await fetch(`${result.url}/api/v1/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.storage).toMatchObject({
      connected: true,
      driver: "sqlite",
    });
  });

  it("serves each active bundle as a scoped authenticated MCP endpoint with working connect snippets", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);
    expect(result.ok).toBe(true);
    const headers = {
      authorization: `Bearer ${result.token}`,
      "content-type": "application/json",
    };
    const spec = JSON.stringify({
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
        "/users/{userId}": {
          get: {
            operationId: "getUser",
            summary: "Get one user",
            parameters: [
              {
                name: "userId",
                in: "path",
                required: true,
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "User" } },
          },
        },
      },
    });
    const intake = await fetch(`${result.url}/api/v1/tenants/default/specs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        contract: "users",
        content: spec,
        baseUrl: "https://api.example.com",
        activate: true,
      }),
    });
    expect(intake.status).toBe(201);
    const intakeBody = (await intake.json()) as { revisionId: string };

    const publish = await fetch(
      `${result.url}/api/v1/tenants/default/bundles`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "core",
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: intakeBody.revisionId,
              prefix: "users",
            },
          ],
        }),
      },
    );
    expect(publish.status).toBe(201);

    const connectRes = await fetch(
      `${result.url}/api/v1/tenants/default/bundles/core/connect`,
      { headers: { authorization: `Bearer ${result.token}` } },
    );
    expect(connectRes.status).toBe(200);
    const connection = (await connectRes.json()) as {
      ready: boolean;
      status: string;
      toolCount: number;
      toolNames: string[];
      mcp: {
        url: string;
        path: string;
        transport: string;
        auth: { envVar: string; header: string };
        test: { method: string; path: string };
      };
      snippets: {
        claudeDesktop: {
          json: { mcpServers: Record<string, { args?: string[] }> };
        };
        cursor: {
          json: {
            mcpServers: Record<
              string,
              { url: string; headers: Record<string, string> }
            >;
          };
        };
        claudeCode: { snippet: string };
      };
      envInstructions: Array<{ variable: string }>;
      eject: { command: string };
    };
    const mcpUrl = `${result.url}/mcp/default/core`;
    expect(connection).toMatchObject({
      ready: true,
      status: "active",
      toolCount: 1,
      toolNames: ["users__listUsers"],
      mcp: {
        url: mcpUrl,
        path: "/mcp/default/core",
        transport: "http",
        auth: { envVar: "CHAINMCP_TOKEN", header: "Authorization" },
        test: {
          method: "POST",
          path: "/api/v1/tenants/default/bundles/core/mcp/test",
        },
      },
      eject: {
        command: expect.stringContaining("--bundle core"),
      },
    });
    expect(connection.mcp.path).toBe("/mcp/default/core");
    expect(connection.snippets.cursor.json.mcpServers["bundle-core"]).toEqual({
      url: mcpUrl,
      headers: { Authorization: "Bearer ${env:CHAINMCP_TOKEN}" },
    });
    expect(
      connection.snippets.claudeDesktop.json.mcpServers["bundle-core"]?.args,
    ).toEqual([
      "-y",
      "mcp-remote",
      mcpUrl,
      "--header",
      "Authorization: Bearer ${CHAINMCP_TOKEN}",
    ]);
    expect(connection.snippets.claudeCode.snippet).toContain(mcpUrl);
    expect(connection.envInstructions.map((entry) => entry.variable)).toContain(
      "CHAINMCP_TOKEN",
    );

    const selftest = await fetch(
      `${result.url}/api/v1/tenants/default/bundles/core/mcp/test`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${result.token}` },
      },
    );
    expect(selftest.status).toBe(200);
    expect(await selftest.json()).toMatchObject({
      ok: true,
      toolCount: 1,
      toolNames: ["users__listUsers"],
      previewToolNames: ["users__listUsers"],
      matchesPreview: true,
    });

    const unauthorized = await fetch(mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(unauthorized.status).toBe(401);

    const client = new Client({
      name: "studio-bundle-client",
      version: "1.0.0",
    });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${result.token}` },
      },
    });
    try {
      await client.connect(transport);
      const listing = await client.listTools();
      expect(listing.tools.map((tool) => tool.name)).toEqual([
        "users__listUsers",
      ]);
      expect(listing.tools[0]?.description).toContain("List users");
    } finally {
      await client.close();
    }

    const inactive = await fetch(
      `${result.url}/api/v1/tenants/default/bundles`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "draft-only",
          autoActivate: false,
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: intakeBody.revisionId,
              prefix: "draft",
            },
          ],
        }),
      },
    );
    expect(inactive.status).toBe(201);
    const inactiveTest = await fetch(
      `${result.url}/api/v1/tenants/default/bundles/draft-only/mcp/test`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${result.token}` },
      },
    );
    expect(inactiveTest.status).toBe(409);
    expect(await inactiveTest.json()).toMatchObject({
      error: { code: "ADMIN_BUNDLE_NOT_ACTIVE" },
    });
  });

  it("records live MCP bundle metrics by revision and serves next-version insights", async () => {
    const upstream = createServer((req, res) => {
      if (req.url?.startsWith("/users")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: "u1",
              name: "Ada",
              email: "ada@example.com",
              debug: "trace payload",
            },
          ]),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    const address = upstream.address();
    if (address === null || typeof address === "string") {
      upstream.close();
      throw new Error("Upstream test server did not bind a port");
    }
    const upstreamUrl = `http://127.0.0.1:${address.port}`;

    const studio = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(studio);
    expect(studio.ok).toBe(true);
    const headers = {
      authorization: `Bearer ${studio.token}`,
      "content-type": "application/json",
    };
    try {
      const spec = JSON.stringify({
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
          "/users/{userId}": {
            get: {
              operationId: "getUser",
              summary: "Get one user",
              parameters: [
                {
                  name: "userId",
                  in: "path",
                  required: true,
                  schema: { type: "string" },
                },
              ],
              responses: { "200": { description: "User" } },
            },
          },
        },
      });
      const intake = await fetch(`${studio.url}/api/v1/tenants/default/specs`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          contract: "users",
          content: spec,
          baseUrl: upstreamUrl,
          allowInsecureHttp: true,
          activate: true,
        }),
      });
      expect(intake.status).toBe(201);
      const intakeBody = (await intake.json()) as { revisionId: string };

      const publish = await fetch(
        `${studio.url}/api/v1/tenants/default/bundles`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: "core",
            tools: [
              {
                contract: "users",
                tool: "listUsers",
                revisionId: intakeBody.revisionId,
                prefix: "users",
              },
              {
                contract: "users",
                tool: "getUser",
                revisionId: intakeBody.revisionId,
                prefix: "users",
              },
            ],
          }),
        },
      );
      expect(publish.status).toBe(201);
      const publishBody = (await publish.json()) as {
        activeRevisionId: string;
      };
      const bundleRevisionId = publishBody.activeRevisionId;

      const mcpUrl = `${studio.url}/mcp/default/core`;
      const client = new Client({
        name: "studio-metrics-client",
        version: "1.0.0",
      });
      const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${studio.token}` },
        },
      });
      try {
        await client.connect(transport);
        const callResult = await client.callTool({
          name: "users__listUsers",
          arguments: {},
        });
        expect(JSON.stringify(callResult)).toContain("Ada");
      } finally {
        await client.close();
      }

      let metricsBody:
        | {
            revisionId: string;
            summary: { totalRequests: number; totalTokens: number };
            byTool: Array<{
              toolName: string;
              requests: number;
              tokens: number;
            }>;
            unusedTools: string[];
          }
        | undefined;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const metricsRes = await fetch(
          `${studio.url}/api/v1/tenants/default/bundles/core/metrics?windowMs=3600000`,
          { headers: { authorization: `Bearer ${studio.token}` } },
        );
        expect(metricsRes.status).toBe(200);
        const candidate = (await metricsRes.json()) as typeof metricsBody;
        if (candidate && candidate.summary.totalRequests > 0) {
          metricsBody = candidate;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(metricsBody).toMatchObject({
        revisionId: bundleRevisionId,
        summary: { totalRequests: 1 },
        byTool: [
          expect.objectContaining({
            toolName: "users__listUsers",
            requests: 1,
          }),
        ],
        unusedTools: ["users__getUser"],
      });
      expect(metricsBody?.summary.totalTokens).toBeGreaterThan(0);

      const eventsRes = await fetch(
        `${studio.url}/api/v1/tenants/default/bundles/core/telemetry?revision=${encodeURIComponent(bundleRevisionId)}`,
        { headers: { authorization: `Bearer ${studio.token}` } },
      );
      expect(eventsRes.status).toBe(200);
      expect(await eventsRes.json()).toMatchObject({
        count: 1,
        events: [
          expect.objectContaining({
            toolName: "users__listUsers",
            contractName: "bundle:core",
            contractRevision: bundleRevisionId,
            bundleId: "core",
          }),
        ],
      });

      const insightsRes = await fetch(
        `${studio.url}/api/v1/tenants/default/bundles/core/insights?windowMs=3600000`,
        { headers: { authorization: `Bearer ${studio.token}` } },
      );
      expect(insightsRes.status).toBe(200);
      const insights = (await insightsRes.json()) as {
        revisionId: string;
        unusedTools: string[];
        suggestions: Array<{ kind: string; toolName: string }>;
        candidateDefinition: { tools: Array<{ tool: string }> };
      };
      expect(insights.revisionId).toBe(bundleRevisionId);
      expect(insights.unusedTools).toEqual(["users__getUser"]);
      expect(insights.suggestions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "remove_unused_tool",
            toolName: "users__getUser",
          }),
        ]),
      );
      expect(
        insights.candidateDefinition.tools.map((tool) => tool.tool),
      ).toEqual(["listUsers"]);
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("downloads a self-hosted zip archive with materialized sources and no Studio/admin secrets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-export-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "export.sqlite");
    const configPath = join(dir, "gateway.config.yaml");
    await writeFile(
      configPath,
      `
version: 1
name: studio-export-test
storage:
  enabled: true
  driver: sqlite
  path: ${dbPath}
`,
      "utf8",
    );
    const studio = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(studio);
    expect(studio.ok).toBe(true);
    const headers = {
      authorization: `Bearer ${studio.token}`,
      "content-type": "application/json",
    };
    const specText = JSON.stringify({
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
        "/users/{userId}": {
          get: {
            operationId: "getUser",
            summary: "Get one user",
            parameters: [
              {
                name: "userId",
                in: "path",
                required: true,
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "User" } },
          },
        },
      },
    });
    const intake = await fetch(`${studio.url}/api/v1/tenants/default/specs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        contract: "users",
        content: specText,
        baseUrl: "https://api.example.com",
        activate: true,
      }),
    });
    expect(intake.status).toBe(201);
    const intakeBody = (await intake.json()) as { revisionId: string };

    const publish = await fetch(
      `${studio.url}/api/v1/tenants/default/bundles`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "core",
          tools: [
            {
              contract: "users",
              tool: "listUsers",
              revisionId: intakeBody.revisionId,
              prefix: "users",
              projection: { include: ["id", "name"] },
              cache: { ttlSeconds: 30 },
            },
            {
              contract: "users",
              tool: "getUser",
              revisionId: intakeBody.revisionId,
              prefix: "users",
              name: "getOneUser",
            },
          ],
        }),
      },
    );
    expect(publish.status).toBe(201);
    const publishBody = (await publish.json()) as {
      activeRevisionId: string;
    };

    const connectRes = await fetch(
      `${studio.url}/api/v1/tenants/default/bundles/core/connect`,
      { headers: { authorization: `Bearer ${studio.token}` } },
    );
    expect(connectRes.status).toBe(200);
    const connection = (await connectRes.json()) as {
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
      path: "/api/v1/tenants/default/bundles/core/export",
      downloadUrl: `${studio.url}/api/v1/tenants/default/bundles/core/export`,
      defaultTransport: "http",
    });
    expect(connection.selfHosted).toMatchObject({
      baseUrlPlaceholder: "https://<your-domain>/mcp",
      envVar: "CHAINMCP_TOKEN",
    });
    expect(
      connection.selfHosted.snippets.cursor.json.mcpServers["bundle-core"]?.url,
    ).toBe("https://<your-domain>/mcp");

    const exportRes = await fetch(
      `${connection.export.downloadUrl}?revision=${encodeURIComponent(publishBody.activeRevisionId)}&transport=http`,
      { headers: { authorization: `Bearer ${studio.token}` } },
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toContain("application/zip");
    expect(exportRes.headers.get("content-disposition")).toContain(
      'filename="chainmcp-default-core-server-',
    );
    const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());
    expect(archiveBytes[0]).toBe(0x50);
    expect(archiveBytes[1]).toBe(0x4b);

    const entries = readZipEntries(archiveBytes);
    const root = "chainmcp-default-core-server/";
    const keys = [...entries.keys()];
    expect(keys.every((key) => key.startsWith(root))).toBe(true);
    const textFile = (path: string): string => {
      const value = entries.get(`${root}${path}`);
      expect(value, `missing archive entry ${path}`).toBeDefined();
      return value!.toString("utf8");
    };
    for (const required of [
      "package.json",
      "chainmcp.config.yaml",
      "chainmcp.manifest.json",
      "descriptors.json",
      "compiled-tools.json",
      "dist/compiled-tools.json",
      "src/server.ts",
      "src/tools.ts",
      "Dockerfile",
      ".dockerignore",
      ".gitignore",
      ".env.example",
      "README.md",
      "bundle.metadata.json",
    ]) {
      expect(textFile(required).length).toBeGreaterThan(0);
    }

    const packageJson = JSON.parse(textFile("package.json")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(packageJson.name).toBe("chainmcp-default-core-server");
    expect(packageJson.dependencies["@chainmcp/server"]).toBeDefined();
    expect(packageJson.dependencies["@chainmcp/admin"]).toBeUndefined();
    expect(packageJson.dependencies["@chainmcp/gateway"]).toBeUndefined();

    const descriptorsRaw = textFile("descriptors.json");
    const descriptors = JSON.parse(descriptorsRaw) as Array<{
      name: string;
      description: string;
      policy?: {
        outputFields?: unknown;
        cacheTtlSeconds?: number;
      };
    }>;
    expect(descriptors.map((tool) => tool.name)).toEqual([
      "users__listUsers",
      "users__getOneUser",
    ]);
    expect(descriptors[0]).toMatchObject({
      description: "List users",
      policy: {
        outputFields: { include: ["id", "name"] },
        cacheTtlSeconds: 30,
      },
    });
    expect(descriptors[1]?.description).toBe("Get one user");

    const manifest = JSON.parse(textFile("chainmcp.manifest.json")) as {
      toolCount: number;
      contractRevision: string;
      sourceHash: string;
      tools: Array<{ name: string }>;
    };
    expect(manifest.toolCount).toBe(2);
    expect(manifest.contractRevision).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(manifest.sourceHash).toBe(
      `sha256:${createHash("sha256").update(descriptorsRaw).digest("hex")}`,
    );
    expect(manifest.tools.map((tool) => tool.name)).toEqual([
      "users__getOneUser",
      "users__listUsers",
    ]);

    const configRaw = textFile("chainmcp.config.yaml");
    expect(configRaw).toContain("CHAINMCP_TOKEN");
    expect(configRaw).toContain("requireInboundAuth: true");
    expect(configRaw).toContain("transport: http");
    expect(configRaw).toContain("host: 0.0.0.0");
    expect(configRaw).toContain("api.example.com");
    expect(configRaw).not.toContain(studio.token);
    const resolvedConfig = resolveConfigSecrets(parseYaml(configRaw), {
      env: { CHAINMCP_TOKEN: "self-hosted-test-token" },
    }).config;
    const parsedConfig = parseConfig(resolvedConfig);
    expect(parsedConfig.server.transport).toBe("http");
    expect(parsedConfig.security.requireInboundAuth).toBe(true);
    expect(parsedConfig.auth.inbound.requireInboundAuth).toBe(true);
    expect(
      parsedConfig.auth.inbound.tokens?.["self-hosted-test-token"],
    ).toEqual({
      tenantId: "default",
      principalId: "self-hosted-client",
      scopes: [],
    });
    expect(parsedConfig.security.allowedUpstreamHosts).toContain(
      "api.example.com",
    );

    expect(textFile(".env.example")).toContain("CHAINMCP_TOKEN=");
    const readme = textFile("README.md");
    expect(readme).toContain("CHAINMCP_TOKEN");
    expect(readme).toContain("https://<your-domain>/mcp");
    expect(readme).toContain("auth.upstream.providers");
    expect(readme).toContain("no Studio admin endpoints");

    const metadata = JSON.parse(textFile("bundle.metadata.json")) as {
      bundleId: string;
      tenantId: string;
      bundleRevisionId: string;
      toolCount: number;
      transport: string;
    };
    expect(metadata).toMatchObject({
      bundleId: "core",
      tenantId: "default",
      bundleRevisionId: publishBody.activeRevisionId,
      toolCount: 2,
      transport: "http",
    });

    const sourceEntries = keys.filter((key) => key.includes("/spec/sources/"));
    expect(sourceEntries).toHaveLength(1);
    expect(entries.get(sourceEntries[0]!)?.toString("utf8")).toBe(specText);

    for (const [path, content] of entries) {
      if (path.endsWith(".zip")) continue;
      const value = content.toString("utf8");
      expect(value, `archive ${path} leaked Studio token`).not.toContain(
        studio.token,
      );
      expect(value, `archive ${path} included admin API path`).not.toContain(
        "/api/v1/tenants",
      );
    }

    const stdioExport = await fetch(
      `${connection.export.downloadUrl}?transport=stdio`,
      { headers: { authorization: `Bearer ${studio.token}` } },
    );
    expect(stdioExport.status).toBe(200);
    const stdioEntries = readZipEntries(
      new Uint8Array(await stdioExport.arrayBuffer()),
    );
    const stdioConfig = stdioEntries
      .get(`${root}chainmcp.config.yaml`)
      ?.toString("utf8");
    expect(stdioConfig).toContain("transport: stdio");
    expect(stdioConfig).not.toContain("requireInboundAuth: true");
  });

  it("persists uploaded sources and bundles across Studio restarts with SQLite", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-persist-"));
    tempDirs.push(dir);
    const sqlitePath = join(dir, "studio-storage.db");
    const configPath = join(dir, "gateway.config.yaml");
    await writeFile(
      configPath,
      `
version: 1
name: studio-persist-test
security:
  allowedUpstreamHosts:
    - api.example.com
storage:
  enabled: true
  driver: sqlite
  path: ${sqlitePath}
`,
      "utf8",
    );

    const spec = JSON.stringify({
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

    const first = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    expect(first.ok).toBe(true);
    activeStudios.push(first);
    const authHeaders = {
      authorization: `Bearer ${first.token}`,
      "content-type": "application/json",
    };

    const intake = await fetch(`${first.url}/api/v1/tenants/default/specs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        contract: "users",
        content: spec,
        baseUrl: "https://api.example.com",
        activate: true,
      }),
    });
    expect(intake.status).toBe(201);
    const intakeBody = (await intake.json()) as { revisionId: string };

    const bundle = await fetch(`${first.url}/api/v1/tenants/default/bundles`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        id: "core",
        tools: [
          {
            contract: "users",
            tool: "listUsers",
            revisionId: intakeBody.revisionId,
            prefix: "users",
          },
        ],
      }),
    });
    expect(bundle.status).toBe(201);
    await first.close?.();

    const second = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    expect(second.ok).toBe(true);
    activeStudios.push(second);
    const secondHeaders = {
      authorization: `Bearer ${second.token}`,
    };

    const sources = await fetch(
      `${second.url}/api/v1/tenants/default/sources`,
      { headers: secondHeaders },
    );
    expect(sources.status).toBe(200);
    const sourcesBody = (await sources.json()) as {
      sources: Array<{
        contractName: string;
        activeRevisionId: string;
        persisted: boolean;
      }>;
    };
    expect(sourcesBody.sources).toMatchObject([
      {
        contractName: "users",
        activeRevisionId: intakeBody.revisionId,
        persisted: true,
      },
    ]);

    const bundles = await fetch(
      `${second.url}/api/v1/tenants/default/bundles/core`,
      { headers: secondHeaders },
    );
    expect(bundles.status).toBe(200);
    expect(await bundles.json()).toMatchObject({
      id: "core",
      status: "active",
      toolCount: 1,
      maxTools: 40,
    });
  });

  it("rejects token shorter than 16 characters", async () => {
    const result = await studioCommand({
      token: "short",
      port: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("at least 16 characters");
  });

  it("refuses to bind to non-loopback host without allowRemote: true", async () => {
    const result = await studioCommand({
      host: "0.0.0.0",
      port: 0,
      allowRemote: false,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Refusing to bind");
  });

  it("enforces DNS rebinding Host header defense", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    const url = new URL(result.url!);
    const statusCode = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: "/",
          method: "GET",
          headers: { host: "attacker.example.com" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });

    expect(statusCode).toBe(403);
  });

  it("enforces cross-origin and cross-site request protection", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    // Foreign origin rejection
    const crossOriginRes = await fetch(`${result.url}/api/v1/status`, {
      headers: {
        origin: "http://malicious-website.com",
      },
    });
    expect(crossOriginRes.status).toBe(403);
    const crossOriginJson = await crossOriginRes.json();
    expect(crossOriginJson.error.code).toBe("ADMIN_ORIGIN_FORBIDDEN");

    // Cross-site Sec-Fetch-Site rejection
    const crossSiteRes = await fetch(`${result.url}/api/v1/status`, {
      headers: {
        "sec-fetch-site": "cross-site",
      },
    });
    expect(crossSiteRes.status).toBe(403);
    const crossSiteJson = await crossSiteRes.json();
    expect(crossSiteJson.error.code).toBe("ADMIN_ORIGIN_FORBIDDEN");
  });

  it("CLI prints studio help and executes with --json", async () => {
    const logs: string[] = [];
    const io = {
      stdout: (msg: string) => logs.push(msg),
      stderr: (msg: string) => logs.push(msg),
    };

    // 1. Help text contains studio
    const helpCode = await runCli(["--help"], io);
    expect(helpCode).toBe(0);
    expect(logs.join("\n")).toContain("studio");

    logs.length = 0;

    // 2. Run studio with --json
    const studioExitCodePromise = runCli(
      ["studio", "--port", "0", "--json"],
      io,
    );

    // Wait a brief tick for the JSON log to be emitted
    await new Promise((r) => setTimeout(r, 200));

    const jsonOutput = logs.find((l) => l.includes('"ok": true'));
    expect(jsonOutput).toBeDefined();
    const parsed = JSON.parse(jsonOutput!);
    expect(parsed.ok).toBe(true);
    expect(parsed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(parsed.storageDriver).toBe("memory");

    const exitCode = await studioExitCodePromise;
    expect(exitCode).toBe(0);
  });
});

describe("M13-2: Visual tool curation and bidirectional configuration sync", () => {
  it("syncs tool curation updates atomically to chainmcp.config.yaml", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-sync-"));
    tempDirs.push(dir);
    const configPath = join(dir, "chainmcp.config.yaml");

    const initialYaml = `
version: 1
name: petstore
contract:
  source: ./openapi.yaml
`;
    await writeFile(configPath, initialYaml, "utf8");

    // 1. Disable "delete_pet"
    await syncConfigToolCuration(configPath, {
      tenantId: "default",
      contractName: "petstore",
      toolName: "delete_pet",
      enabled: false,
    });

    let content = await readFile(configPath, "utf8");
    let parsed = parseYaml(content);
    expect(parsed.contract?.tools?.exclude).toEqual(["delete_pet"]);

    // 2. Disable another tool "add_pet"
    await syncConfigToolCuration(configPath, {
      tenantId: "default",
      contractName: "petstore",
      toolName: "add_pet",
      enabled: false,
    });

    content = await readFile(configPath, "utf8");
    parsed = parseYaml(content);
    expect(parsed.contract?.tools?.exclude).toEqual(["delete_pet", "add_pet"]);

    // 3. Re-enable "delete_pet"
    await syncConfigToolCuration(configPath, {
      tenantId: "default",
      contractName: "petstore",
      toolName: "delete_pet",
      enabled: true,
    });

    content = await readFile(configPath, "utf8");
    parsed = parseYaml(content);
    expect(parsed.contract?.tools?.exclude).toEqual(["add_pet"]);

    // 4. Re-enable "add_pet" (exclude becomes empty, deleted cleanly)
    await syncConfigToolCuration(configPath, {
      tenantId: "default",
      contractName: "petstore",
      toolName: "add_pet",
      enabled: true,
    });

    content = await readFile(configPath, "utf8");
    parsed = parseYaml(content);
    expect(parsed.contract?.tools).toBeUndefined();
  });

  it("syncs tool curation updates to gateway.config.yaml multi-contract configurations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-gw-sync-"));
    tempDirs.push(dir);
    const configPath = join(dir, "gateway.config.yaml");

    const initialYaml = `
version: 1
contracts:
  users:
    tenantId: default
    destination:
      baseUrl: https://users.example.com
      allowedHosts:
        - users.example.com
  orders:
    tenantId: default
    destination:
      baseUrl: https://orders.example.com
      allowedHosts:
        - orders.example.com
`;
    await writeFile(configPath, initialYaml, "utf8");

    // Prune an endpoint in orders
    await syncConfigToolCuration(configPath, {
      tenantId: "default",
      contractName: "orders",
      toolName: "cancel_order",
      enabled: false,
    });

    const content = await readFile(configPath, "utf8");
    const parsed = parseYaml(content);
    expect(parsed.contracts.orders.tools.exclude).toEqual(["cancel_order"]);
    expect(parsed.contracts.users.tools).toBeUndefined();
  });

  it("serves Web Studio with visual curation UI and syncs curation changes to config", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-live-curate-"));
    tempDirs.push(dir);
    const configPath = join(dir, "gateway.config.yaml");
    const specPath = join(dir, "spec.json");
    await writeFile(
      specPath,
      JSON.stringify({
        openapi: "3.0.0",
        info: { title: "Test", version: "1.0.0" },
        paths: {},
      }),
      "utf8",
    );

    const initialYaml = `
version: 1
name: chainmcp-gateway
contracts:
  - name: test_contract
    tenantId: default
    spec: ${specPath}
    destination:
      baseUrl: https://api.example.com
      allowedHosts:
        - api.example.com
`;
    await writeFile(configPath, initialYaml, "utf8");

    const result = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    if (!result.ok) {
      throw new Error(`studioCommand failed: ${result.error}`);
    }
    activeStudios.push(result);
    expect(result.ok).toBe(true);

    // 1. Verify HTML console includes Tools & Curation section
    const pageRes = await fetch(`${result.url}/`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain("Tools &amp; Curation");
    expect(html).toContain("Refresh tools");

    // 2. Publish descriptors for test_contract
    const desc1 = {
      descriptorVersion: 1,
      name: "query_items",
      description: "Query available items",
      request: { method: "GET", path: "/items" },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
    const desc2 = {
      descriptorVersion: 1,
      name: "delete_item",
      description: "Delete an item",
      request: { method: "DELETE", path: "/items" },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };

    const pubRes = await fetch(
      `${result.url}/api/v1/tenants/default/contracts/test_contract/publish`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${result.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ descriptors: [desc1, desc2] }),
      },
    );
    expect(pubRes.status).toBe(201);

    // 3. GET tools list
    const toolsRes = await fetch(
      `${result.url}/api/v1/tenants/default/contracts/test_contract/tools`,
      {
        headers: { authorization: `Bearer ${result.token}` },
      },
    );
    expect(toolsRes.status).toBe(200);
    const toolsJson = await toolsRes.json();
    expect(toolsJson.tools).toHaveLength(2);
    expect(toolsJson.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      ["delete_item", "query_items"],
    );

    // 4. PATCH disable tool "delete_item"
    const patchRes = await fetch(
      `${result.url}/api/v1/tenants/default/contracts/test_contract/tools/delete_item`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${result.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patchJson = await patchRes.json();
    expect(patchJson.ok).toBe(true);
    expect(patchJson.toolName).toBe("delete_item");
    expect(patchJson.enabled).toBe(false);

    // 5. Verify config file was updated on disk
    const updatedYaml = await readFile(configPath, "utf8");
    const parsedConfig = parseYaml(updatedYaml);
    const updatedContract = parsedConfig.contracts.find(
      (c: { name: string }) => c.name === "test_contract",
    );
    expect(updatedContract.tools.exclude).toEqual(["delete_item"]);
  });

  it("M13-3: serves Interactive Projection Playground UI and supports test-firing", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    // 1. Verify HTML console includes playground sections
    const pageRes = await fetch(`${result.url}/`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('id="playground-section"');
    expect(html).toContain("Projection Playground");
    expect(html).toContain('id="pg-test-fire"');
    expect(html).toContain("playground-diff-grid");
    expect(html).toContain('id="m-savings-pct"');
  });

  it("M13-4: serves Live Shield & OTel Observability Dashboard and metrics endpoint", async () => {
    const result = await studioCommand({
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    // 1. Verify HTML console includes observability dashboard
    const pageRes = await fetch(`${result.url}/`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('id="observability-section"');
    expect(html).toContain("Shield &amp; OTel Observability");
    expect(html).toContain('id="obs-auto-refresh"');
    expect(html).toContain('id="obs-metrics-cards"');
    expect(html).toContain('id="obs-telemetry-table"');

    // 2. Query /api/v1/telemetry/metrics
    const metricsRes = await fetch(`${result.url}/api/v1/telemetry/metrics`, {
      headers: { authorization: `Bearer ${result.token}` },
    });
    expect(metricsRes.status).toBe(200);
    const metricsJson = await metricsRes.json();
    expect(metricsJson.ok).toBe(true);
    expect(metricsJson.summary).toBeDefined();
    expect(metricsJson.summary.totalRequests).toBe(0);
    expect(metricsJson.timeSeries).toHaveLength(12);

    // 3. Query /api/v1/telemetry
    const telemRes = await fetch(`${result.url}/api/v1/telemetry`, {
      headers: { authorization: `Bearer ${result.token}` },
    });
    expect(telemRes.status).toBe(200);
    const telemJson = await telemRes.json();
    expect(telemJson.ok).toBe(true);
    expect(telemJson.events).toEqual([]);
  });

  it("M13-5: serves one-click client export snippets with secret redaction and UI components", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chainmcp-studio-snippets-"));
    tempDirs.push(dir);

    const configContent = `
version: 1
name: studio-export-test
security:
  requireInboundAuth: false
  allowedUpstreamHosts:
    - api.example.com
auth:
  inbound:
    apiKeys:
      super-secret-key-do-not-leak:
        tenantId: default
        principalId: operator
cache:
  redis:
    url: "\${REDIS_URL:-redis://127.0.0.1:6379}"
`;
    const configPath = join(dir, "chainmcp.config.yaml");
    await writeFile(configPath, configContent, "utf8");

    const result = await studioCommand({
      config: configPath,
      port: 0,
      host: "127.0.0.1",
    });
    activeStudios.push(result);

    // 1. Verify HTML console includes export snippet components
    const pageRes = await fetch(`${result.url}/`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('id="export-section"');
    expect(html).toContain("Client Export Snippets");
    expect(html).toContain('id="tab-claude"');
    expect(html).toContain('id="tab-cursor"');
    expect(html).toContain('id="tab-code"');
    expect(html).toContain('id="copy-snippet"');
    expect(html).toContain('id="snippet-content"');
    expect(html).toContain('id="env-instructions-container"');

    // 2. Query /api/v1/export/snippets
    const snippetRes = await fetch(`${result.url}/api/v1/export/snippets`, {
      headers: { authorization: `Bearer ${result.token}` },
    });
    expect(snippetRes.status).toBe(200);
    const snippetJson = await snippetRes.json();
    expect(snippetJson.ok).toBe(true);
    expect(snippetJson.snippets.claudeDesktop).toBeDefined();
    expect(snippetJson.snippets.cursor).toBeDefined();
    expect(snippetJson.snippets.claudeCode).toBeDefined();

    // Verify secret redaction: literal secret MUST NOT leak
    const rawSnippetResponse = JSON.stringify(snippetJson);
    expect(rawSnippetResponse).not.toContain("super-secret-key-do-not-leak");

    // Verify environment variable reference extraction
    const envVars = snippetJson.envInstructions.map(
      (i: { variable: string }) => i.variable,
    );
    expect(envVars).toContain("REDIS_URL");
  });
});
