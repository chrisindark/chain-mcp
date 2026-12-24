# Coalition Curated Bundles

Curated contracts and `DynamicGateway.publishBundle` selections for the
ChainMcp coalition services:

| Bundle                  | Source contract | Tools | Purpose                                                                                               |
| :---------------------- | :-------------- | :---: | :---------------------------------------------------------------------------------------------------- |
| `bundle:echo-gate-diag` | `echo-gate`     |   9   | Health, chat completions, semantic-cache diagnostics, gateway request traces, and analytics.          |
| `bundle:doc-nexus-rag`  | `doc-nexus`     |   6   | Signed-URL ingestion, job status, verbatim query, document list/delete, and span verification.        |
| `bundle:nexestate-ops`  | `nexestate`     |   9   | Read-only lease/arrears/lodge/dorm/cafe/inventory summaries plus maintenance-ticket and lease drafts. |

Each `bundles/*.bundle.json` file is the source of truth for the tool
selection, visible tool names, `maxTools` limit, and the source contract's
destination allowlist. The `contracts/*.openapi.json` files are curated
contracts derived from each service's OpenAPI surface, with transport-controlled
auth headers removed so upstream credentials stay in the gateway's
`credentialProvider` (never in model-supplied tool arguments).

## Verify

From the repository root after `pnpm build`:

```bash
# Each curated contract through chainmcp validate, maxTools enforcement,
# derived MCP annotations, and the SSRF destination allowlist audit.
pnpm --filter @chainmcp/cli exec vitest run tests/coalition-bundles.test.ts

# Or validate a source contract directly:
node packages/cli/dist/bin.js validate \
  --spec examples/coalition/contracts/echo-gate.openapi.json
```

The verification test checks three invariants for every bundle:

1. `chainmcp validate` succeeds and every bundle tool reference resolves to a
   compiled source tool.
2. `publishBundle` succeeds within `maxTools` (and an oversized selection fails
   with `BUNDLE_TOO_LARGE`), preserving derived HTTP method annotations
   (`readOnlyHint`, `destructiveHint`, `idempotentHint`).
3. The effective destination policy is `https` only, has no wildcards, ports,
   credentials, query strings, or fragments, and allows only the expected
   public hostname. Every OpenAPI `servers` URL in the source contract must
   match that allowlist.

## Deployment overrides

The checked-in contracts use `https://<service>.example.com` placeholders. At
deployment time publish the same bundle selection with the real
`destinationPolicy.baseUrl` / `allowedHosts` (and upstream `credentialProvider`)
for your environment; keep the allowlist exact and never add wildcards or
loopback/private hosts.
