import { describe, expect, it } from "vitest";

import { scrubSentryEvent } from "../src/lib/sentry";

describe("scrubSentryEvent", () => {
  it("scrubs headers, URLs, tags, exceptions, breadcrumbs, and nested metadata", () => {
    const event = {
      user: { id: "user-1", email: "owner@example.com" },
      request: {
        url: "https://app.example.com/dashboard?token=secret#frag",
        headers: {
          Authorization: "Bearer abc123",
          "X-API-Key": "key123",
          "User-Agent": "vitest",
        },
        cookies: "session=secret",
        data: { password: "secret" },
      },
      tags: { tenant: "acme", authToken: "tag-secret" },
      message: "failed with Bearer top-secret",
      exception: {
        values: [
          {
            type: "Error",
            value: "postgres://user:dbpass@db.example.com/app failed",
          },
        ],
      },
      breadcrumbs: [
        {
          message: "fetch Bearer crumb-secret",
          data: { url: "https://api.example.com?api_key=crumb-key" },
        },
      ],
      extra: {
        note: "Bearer extra-secret",
        nested: { password: "nested-secret", safe: "ok" },
      },
    } as unknown as Parameters<typeof scrubSentryEvent>[0];

    const scrubbed = scrubSentryEvent(event);
    const serialized = JSON.stringify(scrubbed);

    expect(scrubbed.user).toBeUndefined();
    expect(scrubbed.request?.headers?.Authorization).toBe("[REDACTED]");
    expect(scrubbed.request?.headers?.["X-API-Key"]).toBe("[REDACTED]");
    expect(scrubbed.request?.url).toBe("https://app.example.com/dashboard");
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("dbpass");
    expect(serialized).not.toContain("crumb-key");
    expect(scrubbed.tags).toMatchObject({ authToken: "[REDACTED]" });
  });
});
