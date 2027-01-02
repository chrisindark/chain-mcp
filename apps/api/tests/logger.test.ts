import { afterEach, describe, expect, it, vi } from "vitest";

import { redactSensitiveText, writeStructuredError } from "../src/logger.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("API structured error logging", () => {
  it("redacts bearer tokens, credential URLs, and secret query values", () => {
    const input =
      "failed Bearer abc.def?token=querysecret via postgresql://user:dbpass@db.example.com/app";
    const output = redactSensitiveText(input);
    expect(output).not.toContain("abc.def");
    expect(output).not.toContain("querysecret");
    expect(output).not.toContain("dbpass");
    expect(output).toContain("Bearer [REDACTED]");
    expect(output).toContain("token=[REDACTED]");
  });

  it("writes redacted error payloads including service and version", () => {
    const prevProject = process.env.PROJECT_NAME;
    const prevVersion = process.env.VERSION;
    process.env.PROJECT_NAME = "chain-mcp";
    process.env.VERSION = "9.9.9";
    const write = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      const error = new Error(
        "connect postgres://u:secret@db/x with Bearer token-1",
      );
      writeStructuredError("failed", error, {
        authorization: "Bearer extra",
        detail: "password=hidden",
      });
      const line = String(write.mock.calls[0]?.[0] ?? "");
      expect(line).not.toContain("secret");
      expect(line).not.toContain("token-1");
      expect(line).not.toContain("hidden");
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(parsed.service).toBe("chain-mcp");
      expect(parsed.version).toBe("9.9.9");
    } finally {
      if (prevProject === undefined) delete process.env.PROJECT_NAME;
      else process.env.PROJECT_NAME = prevProject;
      if (prevVersion === undefined) delete process.env.VERSION;
      else process.env.VERSION = prevVersion;
    }
  });
});
