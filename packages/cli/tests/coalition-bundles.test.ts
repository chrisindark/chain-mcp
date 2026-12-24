import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { classifyAddress, normalizeAllowedHost } from "@chainmcp/executor";
import {
  DynamicGateway,
  readBundleDefinition,
  type ContractDestinationPolicy,
  type ContractLimits,
} from "@chainmcp/gateway";
import { describe, expect, it } from "vitest";

import { validateCommand } from "../src/commands/validate.js";

interface CoalitionBundle {
  id: string;
  tenantId: string;
  maxTools: number;
  source: {
    contractName: string;
    spec: string;
    destinationPolicy: ContractDestinationPolicy;
    limits: ContractLimits;
  };
  tools: Array<{
    contract: string;
    tool: string;
    name: string;
    description: string;
  }>;
}

const COALITION_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../examples/coalition",
);
const BUNDLE_IDS = [
  "echo-gate-diag",
  "doc-nexus-rag",
  "nexestate-ops",
] as const;

const READ_ONLY_TOOLS: Record<string, readonly string[]> = {
  "echo-gate-diag": [
    "echo_gate_health_check",
    "echo_gate_health",
    "echo_gate_list_traces",
    "echo_gate_get_trace",
    "echo_gate_analytics_dashboard",
    "echo_gate_analytics_latency",
    "echo_gate_analytics_group_by",
  ],
  "doc-nexus-rag": ["get_job_status", "list_documents", "verify_span"],
  "nexestate-ops": [
    "list_leases",
    "get_arrears_summary",
    "get_lodge_summary",
    "get_dormitory_summary",
    "get_cafe_daily_summary",
    "list_inventory_products",
    "get_inventory_low_stock",
  ],
};

const MUTATING_TOOLS: Record<string, readonly string[]> = {
  "echo-gate-diag": [
    "echo_gate_chat_completion",
    "echo_gate_semantic_cache_search",
  ],
  "doc-nexus-rag": [
    "ingest_document_by_url",
    "query_documents",
    "delete_document",
  ],
  "nexestate-ops": ["create_maintenance_ticket", "create_lease_draft"],
};

function readBundle(id: string): {
  bundle: CoalitionBundle;
  specPath: string;
  specText: string;
} {
  const bundleDir = join(COALITION_DIR, "bundles");
  const bundle = JSON.parse(
    readFileSync(join(bundleDir, `${id}.bundle.json`), "utf8"),
  ) as CoalitionBundle;
  const specPath = resolve(bundleDir, bundle.source.spec);
  return {
    bundle,
    specPath,
    specText: readFileSync(specPath, "utf8"),
  };
}

function assertAllowlistAudit(
  policy: ContractDestinationPolicy,
  specText: string,
): void {
  expect(policy.allowInsecureHttp).not.toBe(true);
  expect(policy.allowedHosts.length).toBeGreaterThan(0);

  const baseUrl = new URL(policy.baseUrl);
  expect(baseUrl.protocol).toBe("https:");
  expect(baseUrl.username).toBe("");
  expect(baseUrl.password).toBe("");
  expect(baseUrl.port).toBe("");
  expect(baseUrl.search).toBe("");
  expect(baseUrl.hash).toBe("");

  for (const rawHost of policy.allowedHosts) {
    const host = normalizeAllowedHost(rawHost);
    expect(host).toBe(rawHost);
    expect(host).not.toMatch(/[*]/);
    if (isIP(host) !== 0) {
      expect(classifyAddress(host)).toBe("public");
    } else {
      expect(host).not.toBe("localhost");
      expect(host).not.toMatch(/\.localhost$|\.local$|\.internal$/);
    }
  }

  expect(policy.allowedHosts).toContain(baseUrl.hostname.toLowerCase());

  const spec = JSON.parse(specText) as {
    servers?: Array<{ url?: string }>;
    paths?: Record<string, unknown>;
  };
  expect(spec.servers?.length).toBeGreaterThan(0);
  for (const server of spec.servers ?? []) {
    expect(typeof server.url).toBe("string");
    const url = new URL(server.url ?? "");
    expect(url.protocol).toBe("https:");
    expect(url.username).toBe("");
    expect(url.password).toBe("");
    expect(url.port).toBe("");
    expect(url.search).toBe("");
    expect(url.hash).toBe("");
    expect(policy.allowedHosts.map((h) => h.toLowerCase())).toContain(
      url.hostname.toLowerCase(),
    );
  }
  for (const path of Object.keys(spec.paths ?? {})) {
    expect(path.startsWith("/")).toBe(true);
  }
}

describe("coalition curated bundles", () => {
  it("has exactly the three coalition bundle definitions", () => {
    expect([...BUNDLE_IDS].sort()).toEqual([
      "doc-nexus-rag",
      "echo-gate-diag",
      "nexestate-ops",
    ]);
  });

  describe.each(BUNDLE_IDS)("bundle:%s", (bundleId) => {
    it("passes chainmcp validate and references real source tools", async () => {
      const { bundle, specPath } = readBundle(bundleId);
      const validation = await validateCommand({
        spec: specPath,
        cwd: COALITION_DIR,
      });

      expect(validation.ok).toBe(true);
      expect(validation.contractKind).toBe("openapi");
      expect(
        validation.diagnostics.filter((d) => d.severity === "error"),
      ).toEqual([]);
      expect(validation.toolCount).toBeGreaterThanOrEqual(bundle.tools.length);
      for (const ref of bundle.tools) {
        expect(ref.contract).toBe(bundle.source.contractName);
        expect(validation.toolNames).toContain(ref.tool);
      }
    });

    it("publishes through maxTools enforcement with derived HTTP annotations", async () => {
      const { bundle, specText } = readBundle(bundleId);
      const gateway = new DynamicGateway();

      await gateway.publishContract({
        tenantId: bundle.tenantId,
        contractName: bundle.source.contractName,
        source: specText,
        destinationPolicy: bundle.source.destinationPolicy,
        limits: bundle.source.limits,
      });

      const revision = await gateway.publishBundle({
        tenantId: bundle.tenantId,
        id: bundle.id,
        maxTools: bundle.maxTools,
        tools: bundle.tools,
      });

      expect(revision.contractName).toBe(`bundle:${bundle.id}`);
      expect(revision.tools).toHaveLength(bundle.tools.length);
      expect(revision.tools.length).toBeLessThanOrEqual(bundle.maxTools);
      expect(revision.tools.map((tool) => tool.name)).toEqual(
        bundle.tools.map((tool) => tool.name),
      );

      const definition = readBundleDefinition(revision);
      expect(definition?.bundleId).toBe(bundle.id);
      expect(definition?.maxTools).toBe(bundle.maxTools);
      expect(definition?.tools.map((tool) => tool.tool)).toEqual(
        bundle.tools.map((tool) => tool.tool),
      );

      const byName = new Map(revision.tools.map((tool) => [tool.name, tool]));
      for (const name of READ_ONLY_TOOLS[bundleId] ?? []) {
        expect(byName.get(name)?.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        });
      }
      for (const name of MUTATING_TOOLS[bundleId] ?? []) {
        const annotations = byName.get(name)?.annotations;
        expect(annotations?.readOnlyHint).toBe(false);
        expect(annotations?.destructiveHint).toBe(name === "delete_document");
        expect(annotations?.idempotentHint).toBe(name === "delete_document");
      }

      await expect(
        gateway.publishBundle({
          tenantId: bundle.tenantId,
          id: `${bundle.id}-overflow`,
          maxTools: bundle.tools.length - 1,
          tools: bundle.tools,
        }),
      ).rejects.toMatchObject({ code: "BUNDLE_TOO_LARGE" });
    });

    it("passes the SSRF destination allowlist audit", async () => {
      const { bundle, specText } = readBundle(bundleId);
      const gateway = new DynamicGateway();

      await gateway.publishContract({
        tenantId: bundle.tenantId,
        contractName: bundle.source.contractName,
        source: specText,
        destinationPolicy: bundle.source.destinationPolicy,
        limits: bundle.source.limits,
      });
      const revision = await gateway.publishBundle({
        tenantId: bundle.tenantId,
        id: bundle.id,
        maxTools: bundle.maxTools,
        tools: bundle.tools,
      });

      expect([...revision.destinationPolicy.allowedHosts]).toEqual([
        ...bundle.source.destinationPolicy.allowedHosts,
      ]);
      expect(revision.destinationPolicy.baseUrl).toBe(
        bundle.source.destinationPolicy.baseUrl,
      );
      assertAllowlistAudit(revision.destinationPolicy, specText);
    });
  });
});
