#!/usr/bin/env node
// Tests for scripts/publish-packages.mjs. Run with: node --test scripts/
//
// Asserts dependency-ordered planning, already-published skipping, and
// that publish arguments always carry the boolean --provenance CLI flag
// (the only channel pnpm honors; .npmrc/env values arrive as strings).

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPublishArgs,
  planPublication,
  publishAll,
  sortTopologically,
} from "./publish-packages.mjs";

function pkg(name, extra = {}) {
  return {
    name,
    version: "1.2.3",
    dir: `/packages/${name}`,
    access: "public",
    packageJson: { name, version: "1.2.3", ...extra },
  };
}

test("sortTopologically orders dependencies before dependents", () => {
  const core = pkg("@chainmcp/core");
  const gateway = pkg("@chainmcp/gateway", {
    dependencies: { "@chainmcp/core": "workspace:*" },
  });
  const cli = pkg("@chainmcp/cli", {
    dependencies: {
      "@chainmcp/gateway": "workspace:*",
      "@chainmcp/core": "workspace:*",
    },
  });
  const sorted = sortTopologically([cli, gateway, core]).map((p) => p.name);
  assert.deepEqual(sorted, [
    "@chainmcp/core",
    "@chainmcp/gateway",
    "@chainmcp/cli",
  ]);
});

test("sortTopologically breaks ties alphabetically and rejects cycles", () => {
  const b = pkg("@chainmcp/b");
  const a = pkg("@chainmcp/a");
  assert.deepEqual(
    sortTopologically([b, a]).map((p) => p.name),
    ["@chainmcp/a", "@chainmcp/b"],
  );
  const x = pkg("@chainmcp/x", {
    dependencies: { "@chainmcp/y": "workspace:*" },
  });
  const y = pkg("@chainmcp/y", {
    dependencies: { "@chainmcp/x": "workspace:*" },
  });
  assert.throws(() => sortTopologically([x, y]), /circular/);
});

test("planPublication skips versions already on the registry", () => {
  const core = pkg("@chainmcp/core");
  const cli = pkg("@chainmcp/cli");
  const { toPublish, skipped } = planPublication(
    [core, cli],
    new Set(["@chainmcp/core@1.2.3"]),
  );
  assert.deepEqual(
    toPublish.map((p) => p.name),
    ["@chainmcp/cli"],
  );
  assert.deepEqual(
    skipped.map((p) => p.name),
    ["@chainmcp/core"],
  );
});

test("buildPublishArgs always passes the --provenance flag", () => {
  const args = buildPublishArgs(pkg("@chainmcp/core"));
  assert.ok(args.includes("--provenance"));
  assert.equal(args[args.indexOf("--access") + 1], "public");
  assert.equal(args[args.indexOf("--tag") + 1], "latest");
});

test("publishAll publishes in order, skips existing, reports failures", async () => {
  const core = pkg("@chainmcp/core");
  const bad = pkg("@chainmcp/bad", {
    dependencies: { "@chainmcp/core": "workspace:*" },
  });
  const cli = pkg("@chainmcp/cli", {
    dependencies: { "@chainmcp/core": "workspace:*" },
  });
  const publishedOrder = [];
  const lines = [];
  const result = await publishAll({
    packages: [cli, bad, core],
    existsOnRegistry: async (name) => name === "@chainmcp/core",
    publish: async (p) => {
      if (p.name === "@chainmcp/bad") throw new Error("boom");
      publishedOrder.push(p.name);
    },
    log: (line) => lines.push(line),
  });
  assert.deepEqual(publishedOrder, ["@chainmcp/cli"]);
  assert.deepEqual(
    result.skipped.map((p) => p.name),
    ["@chainmcp/core"],
  );
  assert.deepEqual(
    result.failed.map((f) => f.pkg.name),
    ["@chainmcp/bad"],
  );
  assert.ok(lines.includes("New tag: @chainmcp/cli@1.2.3"));
});
