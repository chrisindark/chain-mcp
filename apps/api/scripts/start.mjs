#!/usr/bin/env node
// Starts the compiled server after loading env files for the current NODE_ENV
// (preserves existing process.env values and uses the standard env-file precedence).
import { loadApiEnv } from "./env.mjs";

loadApiEnv();
await import("../dist/server.js");
