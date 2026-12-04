import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  createMemoryStorageDriver,
  createSqliteStorageDriver,
} from "../src/index.js";

const NAMESPACE = "chainmcp_json_handles";
const TTL_MS = 120;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function payloadOf(bytes: number): string {
  return JSON.stringify({
    records: Array.from({ length: Math.ceil(bytes / 96) }, (_, index) => ({
      id: index,
      name: `record-${index}`,
      active: index % 2 === 0,
    })),
  });
}

function countBlobRows(dbPath: string, namespace: string): number {
  const reader = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = reader
      .prepare(
        "SELECT COUNT(*) AS count FROM chainmcp_blobs WHERE namespace = ?",
      )
      .get(namespace) as { count: number };
    return Number(row.count);
  } finally {
    reader.close();
  }
}

/** Bytes held by the SQLite database file plus its WAL sidecars. */
async function sqliteFootprint(dbPath: string): Promise<number> {
  const directory = dirname(dbPath);
  const prefix = basename(dbPath);
  let total = 0;
  for (const name of await readdir(directory)) {
    if (name === prefix || name.startsWith(`${prefix}-`)) {
      total += (await stat(join(directory, name))).size;
    }
  }
  return total;
}

describe("storage soak (M15)", () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("keeps SQLite growth bounded under sustained result-handle payload writes", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "chainmcp-soak-"));
    const dbPath = join(tempDir, "studio.db");
    const storage = createSqliteStorageDriver({ path: dbPath });
    await storage.init();
    const blobs = storage.getBlobPayloadStore(NAMESPACE);

    const payload = payloadOf(8 * 1024);
    const batches = 8;
    const perBatch = 300;
    const totalWrites = batches * perBatch;
    const writtenBytes = totalWrites * Buffer.byteLength(payload, "utf8");

    let peakRows = 0;
    let handle = 0;
    try {
      for (let batch = 0; batch < batches; batch++) {
        for (let index = 0; index < perBatch; index++) {
          handle += 1;
          await blobs.put(`rhv1.soak-${handle}`, payload, {
            tenantId: "tenant-soak",
            principalId: "load",
            ttlMs: TTL_MS,
          });
        }
        peakRows = Math.max(peakRows, countBlobRows(dbPath, NAMESPACE));
        // Let the batch age past the TTL so write-time cleanup can reclaim it.
        await sleep(TTL_MS + 40);
      }

      // The live set is TTL-bounded, not traffic-bounded: it never approaches
      // the total number of writes.
      expect(peakRows).toBeLessThan(totalWrites / 2);

      await sleep(TTL_MS + 40);
      expect(await blobs.pruneExpired()).toBeGreaterThanOrEqual(0);
      expect(countBlobRows(dbPath, NAMESPACE)).toBe(0);
    } finally {
      await storage.close();
    }

    // Close checkpoints the WAL. The file may retain free pages, but it must
    // stay small next to the full written volume, which is what an unbounded
    // store would hold.
    expect(await sqliteFootprint(dbPath)).toBeLessThan(writtenBytes / 2);
  });

  it("reclaims expired memory-driver payloads during sustained writes", async () => {
    const storage = createMemoryStorageDriver();
    await storage.init();
    const blobs = storage.getBlobPayloadStore(NAMESPACE);
    const payload = payloadOf(1024);

    try {
      const rounds = 20;
      const perRound = 200;
      const totalWrites = rounds * perRound;

      for (let round = 0; round < rounds; round++) {
        for (let index = 0; index < perRound; index++) {
          await blobs.put(`rhv1.mem-${round}-${index}`, payload, {
            ttlMs: 5,
          });
        }
        // Age the round past the TTL so the next round's write-time cleanup
        // reclaims it.
        await sleep(15);
      }

      // Only the most recent round can still be retained; everything earlier
      // was reclaimed by the periodic write-time cleanup.
      const firstPrune = await blobs.pruneExpired();
      expect(firstPrune).toBeLessThan(perRound * 3);
      expect(firstPrune).toBeLessThan(totalWrites / 2);
      expect(await blobs.pruneExpired()).toBe(0);
      expect(await blobs.get("rhv1.mem-0-0")).toBeNull();
    } finally {
      await storage.close();
    }
  });
});
