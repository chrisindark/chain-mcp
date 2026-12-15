---
"@chainmcp/gateway": minor
"@chainmcp/admin": minor
---

Add curated multi-spec tool bundles (ADR 0038). `DynamicGateway.publishBundle` materializes a named selection of tools across contracts as the derived `bundle:<id>` contract with allowlist intersection, scope union, `maxTools`/collision/empty/oversized/missing-source guardrails, and rollback/disable through the existing revision machinery. The admin API exposes bundle publish, list, detail, activate, rollback, and disable routes, plus OpenAPI spec intake (`POST /api/v1/tenants/{tenant}/specs`) that compiles pasted, uploaded, or URL-fetched documents through the shared SSRF-protected loader and records non-active draft revisions with compiler diagnostics returned verbatim. `@chainmcp/executor` now exports that shared spec loader (re-exported unchanged by the CLI), and `DynamicGateway.publishContract` accepts an explicit `strict` compile flag.
