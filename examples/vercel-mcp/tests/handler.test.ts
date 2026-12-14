import { describe, expect, it } from "vitest";
import { once } from "node:events";
import http from "node:http";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

import { buildHandler, MCP_PATH } from "../src/handler.js";

const TOKEN = "test-inbound-token";

async function mount(
  env: Parameters<typeof buildHandler>[0],
): Promise<{ url: URL; close: () => Promise<void> }> {
  const handler = await buildHandler(env);
  const server = http.createServer(handler.handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Expected a bound TCP address");
  }

  return {
    url: new URL(`http://127.0.0.1:${address.port}${MCP_PATH}`),
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
    },
  };
}

describe("vercel example handler", () => {
  it("refuses to build without inbound auth", async () => {
    await expect(buildHandler({})).rejects.toThrow(
      /Refusing to start without inbound authentication/,
    );
  });

  it("serves the published petstore contract to an authenticated client", async () => {
    const mounted = await mount({ CHAINMCP_INBOUND_TOKEN: TOKEN });

    try {
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(mounted.url, {
          requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
        }),
      );

      const listing = await client.listTools();
      expect(listing.tools.map((tool) => tool.name)).toContain(
        "findPetsByStatus",
      );
      expect(listing.tools.map((tool) => tool.name)).toContain("getPetById");

      await client.close();
    } finally {
      await mounted.close();
    }
  });

  it("rejects unauthenticated requests", async () => {
    const mounted = await mount({ CHAINMCP_INBOUND_TOKEN: TOKEN });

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
    } finally {
      await mounted.close();
    }
  });
});
