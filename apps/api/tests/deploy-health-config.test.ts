import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const dockerfileUrl = new URL("../Dockerfile", import.meta.url);
const renderUrl = new URL("../../../render.yaml", import.meta.url);
const railwayUrl = new URL("../../../railway.json", import.meta.url);

describe("deploy health configuration", () => {
  it("points the Docker HEALTHCHECK at the dependency-free liveness route", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8");
    const healthcheckLine = dockerfile
      .split("\n")
      .find((line) => line.includes("HEALTHCHECK"));
    expect(healthcheckLine).toBeDefined();
    const cmdLine = dockerfile
      .split("\n")
      .find((line) => line.trimStart().startsWith("CMD node -e"));
    expect(cmdLine).toBeDefined();
    expect(cmdLine).toContain("/api/v1/health/live");
    expect(cmdLine).not.toMatch(/\/api\/v1\/health(?![/\w-])/);
    expect(cmdLine).toContain("process.exit(r.ok ? 0 : 1)");
  });

  it("points render.yaml at the dependency-free liveness route", async () => {
    const render = await readFile(renderUrl, "utf8");
    expect(render).toContain("healthCheckPath: /api/v1/health/live");
  });

  it("points railway.json deploy.healthcheckPath at the dependency-free liveness route", async () => {
    const railway = JSON.parse(await readFile(railwayUrl, "utf8")) as {
      deploy?: { healthcheckPath?: string };
    };
    expect(railway.deploy?.healthcheckPath).toBe("/api/v1/health/live");
  });
});
