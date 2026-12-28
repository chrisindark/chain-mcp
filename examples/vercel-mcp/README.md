# Vercel Serverless MCP Gateway

Serves a ChainMcp dynamic gateway as a Vercel Node function. The OpenAPI
contract is compiled inside the function, so no build-time code generation step
is involved.

- **Handler:** `src/handler.ts` builds the gateway, publishes the contract and
  calls `createMcpHttpHandler` from `@chainmcp/server`.
- **Contract:** `specs/petstore.json` (Swagger Petstore public API, two
  operations).
- **Entry point:** This example no longer ships a repository-root `api/mcp.ts`
  or `vercel.json` — the repository's Vercel projects now live under
  `apps/api` and `apps/web`. To deploy this example directly, add a thin
  `api/mcp.ts` calling `createSingletonHandler()` and a matching `vercel.json`
  with `buildCommand: "pnpm --filter @chainmcp/vercel-example... build"`.

## Endpoint

```
https://<project>.vercel.app/api/mcp
```

Vercel mounts functions under `/api`, so the handler is configured with
`path: "/api/mcp"` instead of the default `/mcp`.

## Deploy

```bash
# from the repository root
cp examples/vercel-mcp/.env.example .env.local   # local only; fill in values
vercel link --yes --project <project-name>
vercel env add CHAINMCP_INBOUND_TOKEN production   # paste a secret token
vercel env add CHAINMCP_INBOUND_TOKEN preview      # staging/PR preview
vercel deploy --prod --yes
```

`buildCommand` is `pnpm --filter @chainmcp/vercel-example... build`, which
compiles the workspace packages the function imports (`dist/` is gitignored, so
a fresh clone has to build them).

## Connect a client

```json
{
  "mcpServers": {
    "chainmcp-vercel": {
      "type": "http",
      "url": "https://<project>.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer <CHAINMCP_INBOUND_TOKEN>" }
    }
  }
}
```

## Environment

| Variable                   | Required | Purpose                                                |
| -------------------------- | -------- | ------------------------------------------------------ |
| `CHAINMCP_INBOUND_TOKEN`   | yes\*    | Bearer token(s) accepted on inbound requests           |
| `CHAINMCP_ALLOW_ANONYMOUS` | no       | `true` serves without inbound auth (demo only)         |
| `PETSTORE_BASE_URL`        | no       | Upstream base URL; its host becomes the SSRF allowlist |

\* The handler throws at first request unless a token is configured or anonymous
access is explicitly allowed.

## Security posture

- Inbound auth is required by default and checked before any tool runs; a
  missing or invalid token returns `401` with a JSON-RPC error body.
- The destination allowlist is derived from `PETSTORE_BASE_URL`, so the executor
  cannot reach any other host, including through redirects.
- The request body cap is 256 KiB and the in-request timeout is 20 s, both below
  Vercel's function limits.
- No session state is retained between invocations, so any instance can serve
  any request.
- In-memory revision registry, rate limiting and caching are per-instance and do
  not survive cold starts; do not enable the revision registry here until a
  shared store exists.

## Local verification

```bash
cd examples/vercel-mcp
pnpm test        # builds a handler, mounts it on a bare Node server, checks auth
pnpm typecheck
```

The tests do not call the upstream API; they assert contract compilation, tool
listing and auth enforcement.
