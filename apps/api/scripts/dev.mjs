#!/usr/bin/env node
// Local live-reload runner for @chainmcp/api:
// builds once, then runs `tsc --watch` alongside Node 22's built-in `--watch`
// and `--env-file-if-exists` using the shared NODE_ENV env-file resolution:
// - test:       .env.test.local, .env.test
// - production: .env.production.local, .env.production, .env
// - otherwise:  .env.development.local, .env.development, .env.local, .env
// - ENV_FILE:   explicit single-file override

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveEnvFiles } from "./env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");
const tscBin = path.resolve(
  appDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsc.cmd" : "tsc",
);

const nodeEnv = process.env.NODE_ENV?.trim() || "development";
const envFiles = resolveEnvFiles(nodeEnv, process.env.ENV_FILE);

const initialBuild = spawnSync(tscBin, ["-p", "tsconfig.build.json"], {
  cwd: appDir,
  stdio: "inherit",
});
if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1);
}

console.log(
  `chainmcp-api dev: watching TypeScript and dist/server.js (NODE_ENV=${nodeEnv}, env files: ${envFiles.join(" -> ")})`,
);

const tscWatch = spawn(
  tscBin,
  ["-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"],
  { cwd: appDir, stdio: "inherit" },
);

// Node evaluates multiple --env-file-if-exists flags left-to-right where later
// files override earlier ones, so reverse resolveEnvFiles()'s highest-to-lowest order.
const serverArgs = [
  ...[...envFiles].reverse().map((file) => `--env-file-if-exists=${file}`),
  "--watch",
  "dist/server.js",
];

const serverWatch = spawn(process.execPath, serverArgs, {
  cwd: appDir,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: nodeEnv,
  },
});

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  tscWatch.kill("SIGTERM");
  serverWatch.kill("SIGTERM");
  process.exit(code);
}

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));
tscWatch.on("exit", (code) => {
  if (!exiting && code && code !== 0) {
    shutdown(code);
  }
});
serverWatch.on("exit", (code) => {
  if (!exiting) {
    shutdown(code ?? 0);
  }
});
