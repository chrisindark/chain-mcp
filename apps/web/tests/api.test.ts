import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  CORRELATION_ID_HEADER,
  formatApiError,
  listTenants,
  REQUEST_ID_HEADER,
} from "../src/lib/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("@chainmcp/web API client", () => {
  it("uses the same-origin proxy by default and sends the bearer token", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_PROXY", "true");
    const fetchMock = vi.fn(async () =>
      Response.json({ tenants: [{ slug: "acme" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tenants = await listTenants("token-a");

    expect(tenants).toEqual([{ slug: "acme" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/v1/tenants");
    expect(init.headers).toMatchObject({ Authorization: "Bearer token-a" });
  });

  it("targets NEXT_PUBLIC_API_URL directly when proxying is disabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_PROXY", "false");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com/");
    const fetchMock = vi.fn(async () => Response.json({ tenants: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await listTenants("token-b");

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.example.com/api/v1/tenants",
    );
  });

  it("surfaces API error messages", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_PROXY", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: { message: "Tenant not found" } },
          { status: 404 },
        ),
      ),
    );

    await expect(listTenants("token-c")).rejects.toThrow("Tenant not found");
  });
});

describe("@chainmcp/web API correlation", () => {
  it("surfaces the correlation id in user-facing API error messages", () => {
    expect(
      formatApiError(new ApiError("Tenant not found", 404, "cid-server-123")),
    ).toBe("Tenant not found (ref: cid-server-123)");
    expect(formatApiError(new ApiError("Tenant not found", 404))).toBe(
      "Tenant not found",
    );
    expect(formatApiError(new Error("offline"))).toBe("offline");
  });

  it("sends a generated correlation and request id with API calls", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_PROXY", "true");
    const fetchMock = vi.fn(async () => Response.json({ tenants: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await listTenants("token-correlation");

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const headers = init.headers as Record<string, string>;
    const correlationId = headers[CORRELATION_ID_HEADER];
    expect(correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(headers[REQUEST_ID_HEADER]).toBe(correlationId);
  });

  it("attaches the server correlation id to API errors and falls back to the client id", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_PROXY", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: { message: "Tenant not found" } },
          {
            status: 404,
            headers: { [CORRELATION_ID_HEADER]: "cid-server-123" },
          },
        ),
      ),
    );

    await expect(listTenants("token-correlation")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      correlationId: "cid-server-123",
      message: "Tenant not found",
    });

    const fetchMock = vi.fn(async () =>
      Response.json(
        { error: { message: "Tenant not found" } },
        { status: 404 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    let caught: unknown;
    try {
      await listTenants("token-correlation");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const sentCorrelation = (
      (fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.headers as
        Record<string, string> | undefined
    )?.[CORRELATION_ID_HEADER];
    expect((caught as ApiError).correlationId).toBe(sentCorrelation);
  });
});
