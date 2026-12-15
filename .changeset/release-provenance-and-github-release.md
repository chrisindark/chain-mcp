---
"@chainmcp/core": patch
---

Fix the release workflow gaps found by the 0.11.1 live test: publish with npm provenance attestations by setting `provenance=true` in `.npmrc` (the Changesets pnpm publish path ignores the `NPM_CONFIG_PROVENANCE` env var, so 0.11.1 published without attestations), and make GitHub release creation self-gating on the root version existing on npm instead of the changesets action's `published` output, which a custom publish command does not reliably set. The step is idempotent and also creates any missed release for an already-published version.
