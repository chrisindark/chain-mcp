import { createSingletonHandler } from "../examples/vercel-mcp/src/handler.js";

/**
 * Vercel Node function entry point.
 *
 * Vercel treats the repository root as the project root for CLI deployments
 * and mounts Node functions under `/api`, so this file is the only artifact
 * that has to live at the top level. The implementation, contract and tests
 * live in `examples/vercel-mcp`.
 *
 * Every request is served by `createMcpHttpHandler`, which applies the same
 * Host/Origin, auth, body-cap and timeout policy as the long-running HTTP
 * server. Serving is per-request, so no session state survives between
 * invocations and any instance can answer any request.
 */
export default createSingletonHandler();
