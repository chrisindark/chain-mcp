import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MemoryStorageDriver,
  createSqliteStorageDriver,
} from "@chainmcp/storage";

import { RESULT_HANDLE_EXPIRED, ResultHandleRegistry } from "../src/handles.js";

const NAMESPACE = "chainmcp_json_handles";
const SECRET = "soak-test-hmac-seed"; // gitleaks:allow

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countHandleRows(dbPath: string): number {
  const reader = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = reader
      .prepare(
        "SELECT COUNT(*) AS count FROM chainmcp_blobs WHERE namespace = ?",
      )
      .get(NAMESPACE) as { count: number };
    return Number(row.count);
  } finally {
    reader.close();
  }
}

async function waitForHandleRows(
  dbPath: string,
  maximum: number,
  timeoutMs = 3_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let rows = countHandleRows(dbPath);
  while (rows > maximum && Date.now() < deadline) {
    await sleep(25);
    rows = countHandleRows(dbPath);
  }
  return rows;
}

function documentOf(bytes: number): unknown {
  return {
    records: Array.from({ length: Math.ceil(bytes / 64) }, (_, index) => ({
      id: index,
      name: `record-${index}`,
      active: index % 2 === 0,
    })),
  };
}

describe("result handle soak (M15)", () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("caps retained handles and persisted payloads under sustained traffic", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "chainmcp-handle-soak-"));
    const dbPath = join(tempDir, "studio.db");
    const driver = createSqliteStorageDriver({ path: dbPath });
    await driver.init();

    const maxTotal = 200;
    const maxTotalBytes = 512 * 1024;
    const registry = new ResultHandleRegistry({
      storageDriver: driver,
      secret: SECRET,
      maxTotal,
      maxTotalBytes,
      maxPerPrincipal: 20,
      maxPerTenant: 60,
      maxBytes: 64 * 1024,
      // Long TTL: expiry cannot be what bounds this workload.
      ttlMs: 300_000,
    });

    const tenants = ["tenant-a", "tenant-b", "tenant-c", "tenant-d"];
    const document = documentOf(2 * 1024);
    const totalWrites = 1_000;

    try {
      let firstHandle: string | undefined;
      for (let index = 0; index < totalWrites; index++) {
        const tenantId = tenants[index % tenants.length]!;
        const handle = await registry.storeAsync(document, {
          tenantId,
          principalId: `principal-${index % 10}`,
        });
        firstHandle ??= handle;
      }

      // The in-memory LRU is capped by count and bytes, not by traffic.
      expect(registry.size).toBeLessThanOrEqual(maxTotal);
      expect(registry.totalBytesUsed).toBeLessThanOrEqual(maxTotalBytes);
      expect(registry.size).toBeLessThan(totalWrites / 2);

      // Evicted handles delete their persisted copy, so storage tracks the
      // bounded live set instead of every handle ever minted.
      const rows = await waitForHandleRows(dbPath, maxTotal + 50);
      expect(rows).toBeLessThanOrEqual(maxTotal + 50);
      expect(rows).toBeLessThan(totalWrites / 2);

      await expect(
        registry.resolveAsync(firstHandle!, {
          tenantId: tenants[0]!,
          principalId: "principal-0",
        }),
      ).rejects.toThrowError(RESULT_HANDLE_EXPIRED);
    } finally {
      await driver.close();
    }
  });

  it("keeps cache warming from the persistent store within the caps", async () => {
    const driver = new MemoryStorageDriver();
    await driver.init();

    const producer = new ResultHandleRegistry({
      storageDriver: driver,
      secret: SECRET,
      maxTotal: 50,
      ttlMs: 300_000,
    });

    const handles: string[] = [];
    for (let index = 0; index < 10; index++) {
      handles.push(
        await producer.storeAsync(documentOf(512), {
          tenantId: "tenant-a",
          principalId: "principal-a",
        }),
      );
    }

    const consumer = new ResultHandleRegistry({
      storageDriver: driver,
      secret: SECRET,
      maxTotal: 3,
      ttlMs: 300_000,
    });

    try {
      // Each resolution starts from a cold cache and must count against the
      // same caps as a fresh handle.
      for (const handle of handles) {
        await consumer.resolveAsync(handle, {
          tenantId: "tenant-a",
          principalId: "principal-a",
        });
        expect(consumer.size).toBeLessThanOrEqual(3);
      }
    } finally {
      await driver.close();
    }
  });
});
