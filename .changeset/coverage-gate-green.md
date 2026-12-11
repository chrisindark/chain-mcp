---
"@chainmcp/analytics": patch
"@chainmcp/cli": patch
---

Raise analytics and CLI test coverage above the committed P1-4 floors so the CI coverage gate passes. Analytics now covers the console sink's pretty/default/fallback writers, `MemorySink` clear/find, asynchronous `MultiSink` rejection isolation, the MCP-method and GenAI span selectors, error/cache/token attribute mapping, and malformed OTLP envelopes. The CLI covers caller-abort during a remote spec fetch. Tests only; no runtime behavior changed.
