---
"@chainmcp/gateway": minor
"@chainmcp/cli": minor
---

Add first-class operator revision control for the shared gateway registry. `chainmcp gateway revisions|activate|rollback|disable` lists persisted revisions, changes the shared active pointer, and disables a contract, and `@chainmcp/gateway` exports `activateStoredRevision`/`rollbackStoredRevision`/`disableStoredRevision` with the same lifecycle and tool-name collision checks as `ContractRegistry`. Requires `revisionRegistry.enabled`; handlers and credentials are never persisted.
