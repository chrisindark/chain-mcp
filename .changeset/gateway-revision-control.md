---
"@chainmcp/gateway": minor
"@chainmcp/cli": minor
---

Add first-class operator revision control for the shared gateway registry. `chainmcp gateway revisions|activate|rollback` lists persisted revisions and changes the shared active pointer, and `@chainmcp/gateway` exports `activateStoredRevision`/`rollbackStoredRevision` with the same lifecycle and tool-name collision checks as `ContractRegistry`. Requires `revisionRegistry.enabled`; handlers and credentials are never persisted.
