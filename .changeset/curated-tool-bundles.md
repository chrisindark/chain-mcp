---
"@chainmcp/gateway": minor
"@chainmcp/admin": minor
---

Add curated multi-spec tool bundles (ADR 0038). `DynamicGateway.publishBundle` materializes a named selection of tools across contracts as the derived `bundle:<id>` contract with allowlist intersection, scope union, `maxTools`/collision/empty/oversized/missing-source guardrails, and rollback/disable through the existing revision machinery. The admin API exposes bundle publish, list, detail, activate, rollback, and disable routes.
