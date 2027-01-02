import { describe, expect, it } from "vitest";

import { parsePublicEnv } from "../src/lib/env";

describe("parsePublicEnv", () => {
  it("accepts unset optional variables", () => {
    expect(parsePublicEnv({})).toEqual({});
  });

  it("accepts valid URLs, keys, and proxy flags", () => {
    expect(
      parsePublicEnv({
        NEXT_PUBLIC_API_URL: "https://api.example.com",
        NEXT_PUBLIC_API_PROXY: "false",
        NEXT_PUBLIC_SUPABASE_URL: "https://xyz.supabase.co",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_123",
        NEXT_PUBLIC_SENTRY_DSN: "https://key@o1.ingest.sentry.io/1",
      }),
    ).toEqual({
      NEXT_PUBLIC_API_URL: "https://api.example.com",
      NEXT_PUBLIC_API_PROXY: "false",
      NEXT_PUBLIC_SUPABASE_URL: "https://xyz.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_123",
      NEXT_PUBLIC_SENTRY_DSN: "https://key@o1.ingest.sentry.io/1",
    });
  });

  it("rejects malformed values", () => {
    expect(() => parsePublicEnv({ NEXT_PUBLIC_API_URL: "not-a-url" })).toThrow(
      /Invalid public environment configuration/,
    );
    expect(() => parsePublicEnv({ NEXT_PUBLIC_API_PROXY: "maybe" })).toThrow(
      /Invalid public environment configuration/,
    );
  });
});
