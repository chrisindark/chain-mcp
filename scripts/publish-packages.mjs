#!/usr/bin/env node
// Publishes every workspace package whose current version is not yet on
// the npm registry, in dependency order, with provenance attestations.
//
// Why not `changeset publish`? Its pnpm publish path never passes
// `--provenance`, and pnpm only honors provenance from the CLI flag: the
// .npmrc/env values arrive as the string "true", which libnpmpublish's
// strict `=== true` check silently ignores, so CI publishes carried no
// attestations. Publishing directly with the flag fixes that.
//
// Already-published versions are skipped (checked against the registry),
// so re-running after a partial failure, or dispatching the release
// workflow again, is safe. Each successful publish prints a
// `New tag: name@version` line, which is the output contract the
// changesets GitHub action parses to report published packages.

import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const EXEC_TIMEOUT_MS = 600_000;
const MAX_PACKAGE_NAME = 214;

function internalDependencies(pkg, names) {
  const deps = new Set();
  for (const section of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    for (const dep of Object.keys(pkg.packageJson[section] ?? {})) {
      if (names.has(dep)) deps.add(dep);
    }
  }
  deps.delete(pkg.name);
  return deps;
}

// Kahn topological sort over internal dependencies, alphabetical for
// ties so publish order is deterministic.
export function sortTopologically(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const names = new Set(byName.keys());
  const remainingDeps = new Map(
    packages.map((pkg) => [pkg.name, internalDependencies(pkg, names)]),
  );
  const sorted = [];
  const emitted = new Set();
  while (emitted.size < packages.length) {
    const ready = [...remainingDeps.entries()]
      .filter(
        ([name, deps]) =>
          !emitted.has(name) && [...deps].every((d) => emitted.has(d)),
      )
      .map(([name]) => name)
      .sort();
    if (ready.length === 0) {
      const stuck = [...remainingDeps.keys()].filter(
        (name) => !emitted.has(name),
      );
      throw new Error(
        `circular internal dependencies among: ${stuck.join(", ")}`,
      );
    }
    for (const name of ready) {
      sorted.push(byName.get(name));
      emitted.add(name);
    }
  }
  return sorted;
}

// publishedKeys holds `${name}@${version}` strings already on the registry.
export function planPublication(packages, publishedKeys) {
  const toPublish = [];
  const skipped = [];
  for (const pkg of packages) {
    if (publishedKeys.has(`${pkg.name}@${pkg.version}`)) {
      skipped.push(pkg);
    } else {
      toPublish.push(pkg);
    }
  }
  return { toPublish, skipped };
}

export function buildPublishArgs(pkg) {
  return [
    "publish",
    "--provenance",
    "--access",
    pkg.access,
    "--tag",
    "latest",
    "--no-git-checks",
  ];
}

async function existsOnRegistry(name, version) {
  try {
    await execFileAsync("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf8",
      timeout: EXEC_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

async function publishPackage(pkg) {
  await execFileAsync("pnpm", buildPublishArgs(pkg), {
    cwd: pkg.dir,
    encoding: "utf8",
    timeout: EXEC_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
}

export async function publishAll({
  packages,
  existsOnRegistry: exists = existsOnRegistry,
  publish = publishPackage,
  log = console.log,
}) {
  const sorted = sortTopologically(packages);
  const publishedKeys = new Set();
  for (const pkg of sorted) {
    if (await exists(pkg.name, pkg.version)) {
      publishedKeys.add(`${pkg.name}@${pkg.version}`);
    }
  }
  const { toPublish, skipped } = planPublication(sorted, publishedKeys);
  const published = [];
  const failed = [];
  for (const pkg of skipped) {
    log(`publish: ${pkg.name}@${pkg.version} already on npm, skipping`);
  }
  for (const pkg of toPublish) {
    log(`publish: ${pkg.name}@${pkg.version} with provenance`);
    try {
      await publish(pkg);
      published.push(pkg);
      // Output contract parsed by changesets/action@v1.
      log(`New tag: ${pkg.name}@${pkg.version}`);
    } catch (error) {
      failed.push({ pkg, message: String(error?.message ?? error) });
      log(`publish: ${pkg.name}@${pkg.version} FAILED`);
    }
  }
  return { published, skipped, failed };
}

export async function discoverPackages(rootDir) {
  const packagesDir = path.join(rootDir, "packages");
  const entries = await readdir(packagesDir, { withFileTypes: true });
  const packages = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(packagesDir, entry.name);
    let packageJson;
    try {
      packageJson = JSON.parse(
        await readFile(path.join(dir, "package.json"), "utf8"),
      );
    } catch {
      continue;
    }
    if (packageJson.private === true || typeof packageJson.name !== "string")
      continue;
    if (packageJson.name.length > MAX_PACKAGE_NAME) continue;
    packages.push({
      name: packageJson.name,
      version: packageJson.version,
      dir,
      access: packageJson.publishConfig?.access ?? "public",
      packageJson,
    });
  }
  packages.sort((a, b) => a.name.localeCompare(b.name));
  return packages;
}

async function main() {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const packages = await discoverPackages(rootDir);
  if (packages.length === 0) {
    throw new Error("no publishable workspace packages found");
  }
  const versions = new Set(packages.map((pkg) => pkg.version));
  if (versions.size !== 1) {
    throw new Error(
      `workspace packages must share one version, found: ${[...versions].join(", ")}`,
    );
  }
  const { published, skipped, failed } = await publishAll({ packages });
  console.log(
    `publish: ${published.length} published, ${skipped.length} already on npm` +
      (failed.length > 0 ? `, ${failed.length} FAILED` : ""),
  );
  if (failed.length > 0) {
    for (const { pkg, message } of failed) {
      console.error(
        `publish: ${pkg.name}@${pkg.version} failed: ${message.split("\n")[0]}`,
      );
    }
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(
      `publish: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
