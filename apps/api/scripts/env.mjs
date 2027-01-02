import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const API_ROOT = path.resolve(__dirname, "..");

/**
 * Resolves env file candidates in highest-to-lowest precedence order for a
 * given NODE_ENV. Already-set process.env variables always win.
 *
 * - test:       .env.test.local, .env.test  (never touches dev or prod files)
 * - production: .env.production.local, .env.production, .env
 *               (never touches .env.development or .env.local)
 * - otherwise:  .env.development.local, .env.development, .env.local, .env
 *
 * An explicit ENV_FILE override restricts loading to that single file.
 */
export function resolveEnvFiles(
  nodeEnv = process.env.NODE_ENV,
  explicitEnvFile = process.env.ENV_FILE,
) {
  const override = explicitEnvFile?.trim();
  if (override) {
    return [override];
  }
  const normalized = nodeEnv?.trim().toLowerCase() || "development";
  if (normalized === "test") {
    return [".env.test.local", ".env.test"];
  }
  if (normalized === "production") {
    return [".env.production.local", ".env.production", ".env"];
  }
  return [".env.development.local", ".env.development", ".env.local", ".env"];
}

/**
 * Parses a simple dotenv file and populates targetEnv without overriding keys
 * that are already defined. Returns the list of file paths loaded.
 */
export function loadApiEnv(options = {}) {
  const rootDir = options.rootDir ?? API_ROOT;
  const targetEnv = options.env ?? process.env;
  const nodeEnv = options.nodeEnv ?? targetEnv.NODE_ENV;
  const explicitEnvFile = options.explicitEnvFile ?? targetEnv.ENV_FILE;
  const candidates = resolveEnvFiles(nodeEnv, explicitEnvFile);
  const loaded = [];

  for (const filename of candidates) {
    const envPath = path.resolve(rootDir, filename);
    if (!fs.existsSync(envPath)) continue;

    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;

      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      if (targetEnv[key] === undefined) {
        targetEnv[key] = value;
      }
    }
    loaded.push(envPath);
  }

  return loaded;
}
