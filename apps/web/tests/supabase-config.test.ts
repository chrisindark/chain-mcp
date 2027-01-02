import { describe, expect, it } from "vitest";

import {
  DEFAULT_SUPABASE_AUTH_COOKIE_NAME,
  resolveSupabaseAuthCookieName,
  supabaseCookieOptions,
} from "../src/lib/supabase/config";

describe("@chainmcp/web supabase cookie isolation", () => {
  it("defaults to an app-specific cookie name separate from Supabase's default sb-<ref>-auth-token", () => {
    expect(DEFAULT_SUPABASE_AUTH_COOKIE_NAME).toBe("sb-chain-mcp-auth-token");
    expect(resolveSupabaseAuthCookieName()).toBe("sb-chain-mcp-auth-token");
    expect(resolveSupabaseAuthCookieName("")).toBe("sb-chain-mcp-auth-token");
    expect(resolveSupabaseAuthCookieName("   ")).toBe(
      "sb-chain-mcp-auth-token",
    );
  });

  it("accepts a valid custom cookie name and rejects unsafe values", () => {
    expect(resolveSupabaseAuthCookieName("  sb-chain-mcp-staging  ")).toBe(
      "sb-chain-mcp-staging",
    );
    expect(resolveSupabaseAuthCookieName("bad name; Path=/")).toBe(
      "sb-chain-mcp-auth-token",
    );
  });

  it("keeps auth cookies host-only with SameSite=Lax", () => {
    expect(supabaseCookieOptions.name).toBe("sb-chain-mcp-auth-token");
    expect(supabaseCookieOptions.path).toBe("/");
    expect(supabaseCookieOptions.sameSite).toBe("lax");
    expect(supabaseCookieOptions.domain).toBeUndefined();
  });
});
