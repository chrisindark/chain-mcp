import { describe, expect, it } from "vitest";
import { once } from "node:events";
import http from "node:http";
import { InMemoryToolRuntime, type ToolDefinition } from "@chainmcp/core";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  createBearerTokenVerifier,
  createMcpHttpHandler,
  type McpServerOptions,
  type NodeMcpHttpHandler,
} from "../src/index.js";

const demoTool: ToolDefinition = {
  name: "getGreeting",
  description: "Greets the caller",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  },
  operation: {},
  async execute(input) {
    const { name } = input as { name: string };
    return { message: `Hello, ${name}!` };
  },
};

const serverOptions: McpServerOptions = {
  name: "handler-server",
  version: "1.0.0",
  createContext: () => ({
    requestId: "req-handler",
    tenantId: "default",
    principal: { id: "anonymous", scopes: [] },
  }),
};

function createTestRuntime(): InMemoryToolRuntime {
  const runtime = new InMemoryToolRuntime();
  runtime.register(demoTool);
  return runtime;
}

/**
 * Mounts a handler-only instance on a bare Node server, exactly as a
 * serverless platform would: nothing calls `serveHttp`, so the handler must
 * enforce the whole policy by itself.
 */
async function mountHandler(
  handler: NodeMcpHttpHandler,
): Promise<{ origin: string; url: URL; close: () => Promise<void> }> {
  const server = http.createServer(handler.handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Expected a bound TCP address");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    url: new URL(`${origin}/mcp`),
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
    },
  };
}

describe("createMcpHttpHandler (handler-only hosting)", () => {
  it("fails closed when no inbound authentication is configured", () => {
    expect(() =>
      createMcpHttpHandler(createTestRuntime(), serverOptions),
    ).toThrow(
      /Refusing to serve MCP from an HTTP handler without authentication/,
    );
  });

  it("does not require explicit opt-in when inbound auth is configured", () => {
    const verifier = createBearerTokenVerifier({
      tokens: {
        "good-token": { tenantId: "tenant-1", principalId: "user-1" },
      },
    });
    expect(() =>
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        verifier,
        requireAuth: true,
      }),
    ).not.toThrow();
  });

  it("serves health probes and places /mcp beside them on the same handler", async () => {
    const mounted = await mountHandler(
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        allowUnauthenticatedHttp: true,
      }),
    );

    try {
      const health = await fetch(`${mounted.origin}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        status: "ok",
        name: "handler-server",
        version: "1.0.0",
      });

      const missing = await fetch(`${mounted.origin}/unknown`);
      expect(missing.status).toBe(404);
    } finally {
      await mounted.close();
    }
  });

  it("completes a full MCP exchange without session state between requests", async () => {
    const mounted = await mountHandler(
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        allowUnauthenticatedHttp: true,
      }),
    );

    try {
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(mounted.url));

      const listing = await client.listTools();
      expect(listing.tools.map((tool) => tool.name)).toEqual(["getGreeting"]);

      const result = await client.callTool({
        name: "getGreeting",
        arguments: { name: "Bob" },
      });
      expect(result.isError).toBeFalsy();
      expect(result.content).toEqual([
        { type: "text", text: JSON.stringify({ message: "Hello, Bob!" }) },
      ]);

      await client.close();
    } finally {
      await mounted.close();
    }
  });

  it("rejects a foreign Origin even when CORS response headers are off", async () => {
    const mounted = await mountHandler(
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        allowUnauthenticatedHttp: true,
      }),
    );

    try {
      const response = await fetch(mounted.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        }),
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { message: "Forbidden: Origin not allowed" },
      });
    } finally {
      await mounted.close();
    }
  });

  it("answers 401 without inbound credentials when auth is required", async () => {
    const verifier = createBearerTokenVerifier({
      tokens: {
        "good-token": { tenantId: "tenant-1", principalId: "user-1" },
      },
    });
    const mounted = await mountHandler(
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        verifier,
        requireAuth: true,
      }),
    );

    try {
      const response = await fetch(mounted.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });

      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        "invalid_token",
      );
    } finally {
      await mounted.close();
    }
  });

  it("enforces the request body cap", async () => {
    const mounted = await mountHandler(
      createMcpHttpHandler(createTestRuntime(), serverOptions, {
        allowUnauthenticatedHttp: true,
        maxRequestBytes: 128,
      }),
    );

    try {
      const response = await fetch(mounted.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "getGreeting", arguments: { name: "x".repeat(256) } },
        }),
      });

      expect(response.status).toBe(413);
    } finally {
      await mounted.close();
    }
  });
});
