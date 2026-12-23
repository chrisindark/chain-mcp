import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  KeyValueRevisionStore,
  type StoredContractRevision,
} from "@chainmcp/gateway";
import { SqliteStorageDriver } from "@chainmcp/storage";

import { runCli } from "../src/cli.js";

const NAMESPACE = "control_test_revisions";
const TENANT = "tenant-a";

function storedRevision(
  overrides: Partial<StoredContractRevision> = {},
): StoredContractRevision {
  return {
    revisionId: "rev_0000000000000001",
    tenantId: TENANT,
    contractName: "petstore",
    sourceHash: "source-1",
    createdAt: 1_700_000_000_000,
    status: "active",
    tools: [
      {
        name: "getPet",
        description: "Get a pet",
        inputSchema: { type: "object" },
      },
    ],
    destinationPolicy: {
      baseUrl: "https://api.example.com",
      allowedHosts: ["api.example.com"],
      allowInsecureHttp: false,
    },
    storedAt: 1_700_000_000_100,
    ...overrides,
  };
}

describe("gateway revision CLI", () => {
  let tempDir: string;
  let dbPath: string;
  let configPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "chainmcp-gateway-revisions-"));
    dbPath = join(tempDir, "revisions.db");
    configPath = join(tempDir, "gateway.config.yaml");
    await writeFile(
      configPath,
      `version: 1
name: revision-control-gateway
tenant: ${TENANT}
revisionIds: content
storage:
  enabled: true
  driver: sqlite
  path: ${JSON.stringify(dbPath)}
revisionRegistry:
  enabled: true
  namespace: ${NAMESPACE}
contracts: []
`,
      "utf8",
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function seed(): Promise<{
    first: StoredContractRevision;
    second: StoredContractRevision;
  }> {
    const driver = new SqliteStorageDriver({ path: dbPath });
    await driver.init();
    try {
      const store = new KeyValueRevisionStore({
        store: driver.getKeyValueStore(NAMESPACE),
      });
      const first = storedRevision({ status: "active" });
      const second = storedRevision({
        revisionId: "rev_0000000000000002",
        sourceHash: "source-2",
        createdAt: 1_700_000_000_200,
        status: "candidate",
      });
      await store.putRevision(first);
      await store.putRevision(second);
      await store.setActive({
        tenantId: TENANT,
        contractName: "petstore",
        revisionId: first.revisionId,
        updatedAt: 1,
      });
      return { first, second };
    } finally {
      await driver.close();
    }
  }

  async function readState(): Promise<{
    active: string | undefined;
    statuses: Record<string, string>;
  }> {
    const driver = new SqliteStorageDriver({ path: dbPath });
    await driver.init();
    try {
      const store = new KeyValueRevisionStore({
        store: driver.getKeyValueStore(NAMESPACE),
      });
      const revisions = await store.listRevisions(TENANT, "petstore");
      return {
        active: (await store.getActive(TENANT, "petstore"))?.revisionId,
        statuses: Object.fromEntries(
          revisions.map((revision) => [revision.revisionId, revision.status]),
        ),
      };
    } finally {
      await driver.close();
    }
  }

  it("lists revisions with the shared active pointer", async () => {
    const { first, second } = await seed();
    const lines: string[] = [];

    const code = await runCli(
      [
        "gateway",
        "revisions",
        "--config",
        configPath,
        "--tenant",
        TENANT,
        "--json",
      ],
      { stdout: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    const output = JSON.parse(lines.join("\n")) as {
      revisions: Array<{
        revisionId: string;
        active: boolean;
        status: string;
      }>;
    };
    expect(output.revisions).toHaveLength(2);
    expect(
      output.revisions.find((item) => item.revisionId === first.revisionId)
        ?.active,
    ).toBe(true);
    expect(
      output.revisions.find((item) => item.revisionId === second.revisionId)
        ?.status,
    ).toBe("candidate");
  });

  it("activates and rolls back a shared revision", async () => {
    const { first, second } = await seed();

    const activateCode = await runCli([
      "gateway",
      "activate",
      "--config",
      configPath,
      "--tenant",
      TENANT,
      "--contract",
      "petstore",
      "--revision",
      second.revisionId,
    ]);
    expect(activateCode).toBe(0);
    expect(await readState()).toEqual({
      active: second.revisionId,
      statuses: {
        [first.revisionId]: "superseded",
        [second.revisionId]: "active",
      },
    });

    const rollbackLines: string[] = [];
    const rollbackCode = await runCli(
      [
        "gateway",
        "rollback",
        "--config",
        configPath,
        "--tenant",
        TENANT,
        "--contract",
        "petstore",
        "--revision",
        first.revisionId,
        "--json",
      ],
      { stdout: (line) => rollbackLines.push(line) },
    );
    expect(rollbackCode).toBe(0);
    const output = JSON.parse(rollbackLines.join("\n")) as {
      revision: { revisionId: string; status: string };
      previousRevision: { revisionId: string; status: string };
    };
    expect(output.revision).toMatchObject({
      revisionId: first.revisionId,
      status: "active",
    });
    expect(output.previousRevision).toMatchObject({
      revisionId: second.revisionId,
      status: "rolled_back",
    });
    expect(await readState()).toEqual({
      active: first.revisionId,
      statuses: {
        [first.revisionId]: "active",
        [second.revisionId]: "rolled_back",
      },
    });
  });

  it("disables the active contract and clears the shared pointer", async () => {
    const { first, second } = await seed();
    const lines: string[] = [];

    const code = await runCli(
      [
        "gateway",
        "disable",
        "--config",
        configPath,
        "--tenant",
        TENANT,
        "--contract",
        "petstore",
        "--json",
      ],
      { stdout: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    const output = JSON.parse(lines.join("\n")) as {
      revision: { revisionId: string; status: string; active: boolean };
    };
    expect(output.revision).toMatchObject({
      revisionId: first.revisionId,
      status: "disabled",
      active: false,
    });
    expect(await readState()).toEqual({
      active: undefined,
      statuses: {
        [first.revisionId]: "disabled",
        [second.revisionId]: "candidate",
      },
    });
  });

  it("fails closed when disabling a contract with no active pointer", async () => {
    await seed();
    const errors: string[] = [];

    await runCli([
      "gateway",
      "disable",
      "--config",
      configPath,
      "--tenant",
      TENANT,
      "--contract",
      "petstore",
    ]);
    const secondCode = await runCli(
      [
        "gateway",
        "disable",
        "--config",
        configPath,
        "--tenant",
        TENANT,
        "--contract",
        "petstore",
      ],
      { stderr: (line) => errors.push(line) },
    );

    expect(secondCode).toBe(1);
    expect(errors.join("\n")).toContain("CONTRACT_NOT_FOUND");
  });

  it("renders a terminal listing with the active marker", async () => {
    const { first } = await seed();
    const lines: string[] = [];

    const code = await runCli(
      ["gateway", "revisions", "--config", configPath, "--tenant", TENANT],
      { stdout: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(lines.join("\n")).toContain(
      `* petstore ${first.revisionId} [active] 1 tools`,
    );
  });

  it("fails closed on unknown revisions and disabled registries", async () => {
    await seed();
    const errors: string[] = [];

    const unknownCode = await runCli(
      [
        "gateway",
        "rollback",
        "--config",
        configPath,
        "--tenant",
        TENANT,
        "--contract",
        "petstore",
        "--revision",
        "rev_missing",
      ],
      { stderr: (line) => errors.push(line) },
    );
    expect(unknownCode).toBe(1);
    expect(errors.join("\n")).toContain("REVISION_NOT_FOUND");

    const disabledPath = join(tempDir, "disabled.config.yaml");
    await writeFile(
      disabledPath,
      `version: 1
name: no-registry
tenant: ${TENANT}
contracts: []
`,
      "utf8",
    );
    const disabledCode = await runCli(
      ["gateway", "revisions", "--config", disabledPath],
      { stderr: (line) => errors.push(line) },
    );
    expect(disabledCode).toBe(1);
    expect(errors.join("\n")).toContain("REVISION_REGISTRY_DISABLED");
    expect(errors.join("\n")).toContain("revisionRegistry.enabled");
  });

  it("requires an explicit tenant when the configuration has none", async () => {
    const noTenantPath = join(tempDir, "no-tenant.config.yaml");
    await writeFile(
      noTenantPath,
      `version: 1
name: no-tenant
revisionIds: content
storage:
  enabled: true
  driver: sqlite
  path: ${JSON.stringify(dbPath)}
revisionRegistry:
  enabled: true
contracts: []
`,
      "utf8",
    );
    const errors: string[] = [];

    const code = await runCli(
      ["gateway", "revisions", "--config", noTenantPath],
      { stderr: (line) => errors.push(line) },
    );

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("TENANT_REQUIRED");
    expect(errors.join("\n")).toContain("--tenant");
  });
});
