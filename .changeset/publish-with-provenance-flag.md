---
"@chainmcp/core": patch
---

Publish releases with npm provenance attestations via a dedicated publish script (`scripts/publish-packages.mjs`) that runs `pnpm publish --provenance` in dependency order and skips versions already on the registry. The Changesets pnpm publish path never passes `--provenance`, and pnpm silently ignores `.npmrc`/env provenance values (they arrive as the string `"true"`), so 0.11.1 and 0.11.2 published without attestations; the explicit CLI flag is the only channel pnpm honors. The GitHub release step now also reads the committed root version and waits longer for npm propagation.
