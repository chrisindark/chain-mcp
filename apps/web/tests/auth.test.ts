import { describe, expect, it } from "vitest";

import {
  buildAuthCallbackUrl,
  isEmailNotConfirmedMessage,
  safeRedirectPath,
  validateNewPassword,
} from "../src/lib/auth";

describe("@chainmcp/web auth helpers", () => {
  it("enforces the minimum password length", () => {
    expect(validateNewPassword("short")).toMatch(/at least 8/i);
    expect(validateNewPassword("1234567")).toMatch(/at least 8/i);
    expect(validateNewPassword("12345678")).toBeNull();
  });

  it("keeps auth redirects strictly same-origin", () => {
    expect(safeRedirectPath("/reset-password")).toBe("/reset-password");
    expect(safeRedirectPath("/settings")).toBe("/settings");
    expect(safeRedirectPath("//evil.example")).toBe("/dashboard");
    expect(safeRedirectPath("https://evil.example/reset")).toBe("/dashboard");
    expect(safeRedirectPath(null)).toBe("/dashboard");
  });

  it("builds safe Supabase PKCE callback URLs", () => {
    expect(
      buildAuthCallbackUrl("https://app.example.com/", "/reset-password"),
    ).toBe("https://app.example.com/auth/callback?next=%2Freset-password");
    expect(
      buildAuthCallbackUrl("http://localhost:3000", "//evil.example"),
    ).toBe("http://localhost:3000/auth/callback?next=%2Fdashboard");
  });

  it("recognises unconfirmed email sign-in errors", () => {
    expect(isEmailNotConfirmedMessage("Email not confirmed")).toBe(true);
    expect(isEmailNotConfirmedMessage("email_not_confirmed")).toBe(true);
    expect(isEmailNotConfirmedMessage("Invalid login credentials")).toBe(false);
  });
});
