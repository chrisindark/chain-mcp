import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertAppDbPasswordAllowed,
  isProductionRuntime,
  parseMigrationArgs,
  resolveMigrationTarget,
  selectMigrationsUpTo,
  stripSslQueryParams,
} from "../scripts/db-client.mjs";
import { loadApiEnv, resolveEnvFiles } from "../scripts/env.mjs";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempEnvDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "chainmcp-env-test-"));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content, "utf8");
  }
  return dir;
}

describe("NODE_ENV-aware env loading", () => {
  it("resolves env files strictly per NODE_ENV", () => {
    expect(resolveEnvFiles("development", undefined)).toEqual([
      ".env.development.local",
      ".env.development",
      ".env.local",
      ".env",
    ]);
    expect(resolveEnvFiles("production", undefined)).toEqual([
      ".env.production.local",
      ".env.production",
      ".env",
    ]);
    expect(resolveEnvFiles("test", undefined)).toEqual([
      ".env.test.local",
      ".env.test",
    ]);
    expect(resolveEnvFiles("production", ".env.staging")).toEqual([
      ".env.staging",
    ]);
  });

  it("loads .env.development in development and isolates test/production runs", async () => {
    const dir = await makeTempEnvDir({
      ".env": "SHARED=base\nONLY_PROD=yes\n",
      ".env.local": "SHARED=local\nONLY_LOCAL=yes\n",
      ".env.development": "SHARED=dev\nONLY_DEV=yes\n",
      ".env.test": "SHARED=test\nONLY_TEST=yes\n",
    });

    const devEnv: Record<string, string | undefined> = { SHARED: "shell" };
    loadApiEnv({ rootDir: dir, env: devEnv, nodeEnv: "development" });
    expect(devEnv.SHARED).toBe("shell");
    expect(devEnv.ONLY_DEV).toBe("yes");
    expect(devEnv.ONLY_LOCAL).toBe("yes");
    expect(devEnv.ONLY_PROD).toBe("yes");
    expect(devEnv.ONLY_TEST).toBeUndefined();

    const prodEnv: Record<string, string | undefined> = {};
    loadApiEnv({ rootDir: dir, env: prodEnv, nodeEnv: "production" });
    expect(prodEnv.SHARED).toBe("base");
    expect(prodEnv.ONLY_PROD).toBe("yes");
    expect(prodEnv.ONLY_DEV).toBeUndefined();
    expect(prodEnv.ONLY_LOCAL).toBeUndefined();
    expect(prodEnv.ONLY_TEST).toBeUndefined();

    const testEnv: Record<string, string | undefined> = {};
    loadApiEnv({ rootDir: dir, env: testEnv, nodeEnv: "test" });
    expect(testEnv.SHARED).toBe("test");
    expect(testEnv.ONLY_TEST).toBe("yes");
    expect(testEnv.ONLY_PROD).toBeUndefined();
    expect(testEnv.ONLY_LOCAL).toBeUndefined();
    expect(testEnv.ONLY_DEV).toBeUndefined();
  });
});

describe("incremental migration targeting", () => {
  const files = [
    "0001_initial_chain_mcp.sql",
    "0002_create_app_role_and_grants.sql",
    "0010_add_templates.sql",
  ];

  it("parses --status, --to, and forwarded pnpm -- separators and rejects typos", () => {
    expect(parseMigrationArgs(["--status"])).toEqual({
      statusOnly: true,
      target: null,
    });
    expect(parseMigrationArgs(["--", "--to=0001"])).toEqual({
      statusOnly: false,
      target: "0001",
    });
    expect(parseMigrationArgs(["--to", "2"])).toEqual({
      statusOnly: false,
      target: "2",
    });
    expect(() => parseMigrationArgs(["--tp=0001"])).toThrow(/Unknown/);
    expect(() => parseMigrationArgs(["--status", "--to=0001"])).toThrow(
      /cannot be combined/,
    );
    expect(() => parseMigrationArgs(["0001"])).toThrow(/--to=0001/);
  });

  it("resolves numeric prefixes, filenames, and slices incrementally", () => {
    expect(resolveMigrationTarget(files, "1")).toBe(
      "0001_initial_chain_mcp.sql",
    );
    expect(resolveMigrationTarget(files, "0002")).toBe(
      "0002_create_app_role_and_grants.sql",
    );
    expect(resolveMigrationTarget(files, "0001_initial_chain_mcp.sql")).toBe(
      "0001_initial_chain_mcp.sql",
    );
    expect(selectMigrationsUpTo(files, "0001")).toEqual([
      "0001_initial_chain_mcp.sql",
    ]);
    expect(selectMigrationsUpTo(files, "2")).toEqual([
      "0001_initial_chain_mcp.sql",
      "0002_create_app_role_and_grants.sql",
    ]);
    expect(() => resolveMigrationTarget(files, "99")).toThrow(/not found/);
    expect(() => resolveMigrationTarget(files, "000")).toThrow(/ambiguous/);
  });
});

describe("migration database safety helpers", () => {
  it("strips SSL query params so explicit TLS config stays authoritative", () => {
    const stripped = stripSslQueryParams(
      "postgresql://u:p@db.example.com:5432/postgres?sslmode=require&sslrootcert=/tmp/ca.crt&options=-csearch_path%3Dpublic",
    );
    const url = new URL(stripped);
    expect(url.searchParams.get("sslmode")).toBeNull();
    expect(url.searchParams.get("sslrootcert")).toBeNull();
    expect(url.searchParams.get("options")).toBe("-csearch_path=public");
  });

  it("treats every production/Vercel spelling as a production runtime", () => {
    expect(isProductionRuntime({ NODE_ENV: "production" })).toBe(true);
    expect(isProductionRuntime({ NODE_ENV: " Production " })).toBe(true);
    expect(isProductionRuntime({ VERCEL: "1" })).toBe(true);
    expect(isProductionRuntime({ VERCEL: "true" })).toBe(true);
    expect(isProductionRuntime({ VERCEL: "YES" })).toBe(true);
    expect(isProductionRuntime({ NODE_ENV: "development" })).toBe(false);
    expect(isProductionRuntime({ VERCEL: "0" })).toBe(false);
  });

  it("refuses the default app password in production but permits it for local development", () => {
    expect(() =>
      assertAppDbPasswordAllowed("chainmcp_app", { NODE_ENV: "development" }),
    ).not.toThrow();
    expect(() =>
      assertAppDbPasswordAllowed("chainmcp_app", { NODE_ENV: "production" }),
    ).toThrow(/default chainmcp_app password/i);
    expect(() =>
      assertAppDbPasswordAllowed("chainmcp_app", { VERCEL: "1" }),
    ).toThrow(/default chainmcp_app password/i);
    expect(() =>
      assertAppDbPasswordAllowed("chainmcp_app", { VERCEL: "yes" }),
    ).toThrow(/default chainmcp_app password/i);
    expect(() =>
      assertAppDbPasswordAllowed("", { NODE_ENV: "development" }),
    ).toThrow(/must not be empty/i);
    expect(() =>
      assertAppDbPasswordAllowed("strong-random-password", {
        NODE_ENV: "production",
      }),
    ).not.toThrow();
  });
});
