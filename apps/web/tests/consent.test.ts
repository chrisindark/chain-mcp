import { describe, expect, it } from "vitest";

import {
  CONSENT_STORAGE_KEY,
  parseConsentChoice,
  shouldEnableTelemetry,
} from "../src/context/consent-context";

describe("@chainmcp/web cookie consent helpers", () => {
  it("uses the chain_mcp_cookie_consent storage key and accepts only explicit choices", () => {
    expect(CONSENT_STORAGE_KEY).toBe("chain_mcp_cookie_consent");
    expect(parseConsentChoice("essential")).toBe("essential");
    expect(parseConsentChoice("all")).toBe("all");
    expect(parseConsentChoice(null)).toBeNull();
    expect(parseConsentChoice("unknown")).toBeNull();
    expect(parseConsentChoice("")).toBeNull();
  });

  it("keeps Vercel telemetry disabled until explicit opt-in", () => {
    expect(shouldEnableTelemetry("loading")).toBe(false);
    expect(shouldEnableTelemetry(null)).toBe(false);
    expect(shouldEnableTelemetry("essential")).toBe(false);
    expect(shouldEnableTelemetry("all")).toBe(true);
  });
});
