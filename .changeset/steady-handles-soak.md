---
"@chainmcp/storage": patch
"@chainmcp/json-navigation": patch
"@chainmcp/server": patch
---

Bound result-handle retention under sustained load: expired blob payloads are pruned on write, evicted or expired handles delete their persisted payload, cache warming from storage respects the handle caps, and `serveHttp` builds one MCP server per session so concurrent sessions no longer fail with HTTP 500.
