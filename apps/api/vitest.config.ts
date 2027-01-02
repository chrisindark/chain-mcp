import { defineConfig } from "vitest/config";

import { loadApiEnv } from "./scripts/env.mjs";

// Strictly isolate test runs: never load .env, .env.local, or .env.development.
process.env.NODE_ENV = "test";
loadApiEnv({ nodeEnv: "test" });

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
