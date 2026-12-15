---
"@chainmcp/core": patch
---

Automate the GitHub release in the release workflow and fix npm provenance publishing. The workflow now configures the npm registry URL and auth token via `actions/setup-node` so publishes carry provenance attestations, and after a successful Changesets publish it pushes the `vX.Y.Z` tag and creates the GitHub release with generated notes and the SBOM attached — no manual `gh release create` step.
