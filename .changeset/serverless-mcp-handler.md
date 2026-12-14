---
"@chainmcp/server": minor
---

Add `createMcpHttpHandler` for handler-only hosting such as serverless
functions and embedded frameworks. It applies the full `serveHttp` policy (Host
and Origin validation, CORS, inbound auth, body caps, timeouts, probes) without
binding a socket or installing process signal handlers, shares policy
resolution through the new `resolveHttpPolicy`, and fails closed unless inbound
authentication is configured or unauthenticated access is explicitly allowed.
