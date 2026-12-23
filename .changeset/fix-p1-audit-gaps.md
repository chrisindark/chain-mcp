---
"@chainmcp/config": minor
"@chainmcp/json-navigation": minor
"@chainmcp/cli": minor
"@chainmcp/server": minor
---

Fix the P1-1–P1-9 audit gaps: persist a shared handle HMAC secret in storage
(or accept `jsonNavigation.handles.secret`) so result handles survive restarts
and resolve across replicas, use a random handle counter seed, allow the empty
tenant scope in unpinned local servers, add a read-only `storage` readiness
dependency, fix healthy `degradedReady` labeling on `/readyz`, resolve relative
`--config` paths and generated tokenizer modules from the config directory, and
emit stable error codes plus accurate `active` state from the gateway revision
commands.
Also refreshes transitive dev dependencies (`vite`, `es-toolkit`) to clear high/critical `pnpm audit` findings.
