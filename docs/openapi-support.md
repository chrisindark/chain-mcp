# OpenAPI Support

## Scope

ChainMcp targets OpenAPI 3.0 and 3.1, subject to the support matrix established by implementation and tests.

## Current implementation (2026-10-21)

`@chainmcp/compiler` implements the parsing, validation, and metadata slices
of Milestone 3, and `@chainmcp/executor` implements the first bounded HTTP
execution slice.

The compiler:

- Parses one YAML or JSON document with the YAML 1.2 core schema, rejecting
  duplicate keys, multiple documents, non-JSON values, deep nesting, cycles,
  and sources above the configured byte limit.
- Validates the OpenAPI version, `info`, `paths`, path items, operations,
  parameters, JSON request bodies, response objects, and security structures.
- Resolves local `$ref`s only, with depth and cycle limits. Remote references
  are rejected rather than fetched.
- Enumerates eligible operations in deterministic path and method order.
- Generates runtime-compatible tool names from `operationId` or a method/path
  fallback, normalizes invalid characters, and reports collisions. Strict mode
  rejects a collision; permissive mode renames it with a warning.
- Builds an object-root input schema from path/query/header parameters and a
  JSON request body mapped to a `body` property. The root rejects undeclared
  properties with `additionalProperties: false`. Records sorted parameter
  bindings and the selected request-body media type for execution.
- Treats credential-carrying header parameters (`Authorization`, `X-API-Key`,
  `X-Admin-Key`, and similar API-key/token headers) as authentication metadata,
  never model-supplied tool inputs. By default `authHeaderPolicy: "map"` strips
  them and maps each to a matching declared `securityScheme`, or synthesizes an
  `apiKey`/HTTP Bearer scheme (for example `X-API-Key` or `Authorization`) when
  none is declared; optional headers produce an anonymous OR alternative and
  required headers make authentication mandatory. `authHeaderPolicy: "strip"`
  removes them with a warning without changing security, and `"reject"` keeps
  the legacy hard-error behavior. Transport/framing headers (`Content-Length`,
  `Host`, `Cookie`, and similar) remain hard errors.
- Translates OpenAPI 3.0 `nullable` into a `"null"` type union (and adds `null`
  to `enum`), preserves OpenAPI 3.1 null unions, normalizes 3.0 boolean
  exclusive bounds to numeric JSON Schema bounds, and drops `readOnly`
  properties from request inputs.
- Preserves supported validation constraints in generated input schemas:
  `minLength`, `maxLength`, `pattern`, `format`, `minimum`, `maximum`,
  `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minItems`, `maxItems`,
  `uniqueItems`, `minProperties`, and `maxProperties`.
- Flattens an `allOf` of object schemas into one object schema when the
  intersection is semantics-preserving, resolving nested local `$ref`s.
  Incompatible properties, non-object members, sibling validation keywords, and
  `oneOf`/`anyOf` input composition is skipped with a warning, keeping the
  tool with supported parameters; `not`/conditional composition is rejected.
- Audits every input schema with `auditInputSchema` and refuses to emit an
  operation the runtime cannot enforce.
- Maps declared responses as metadata: status keys, descriptions, the selected
  media type, and translated response schemas. OpenAPI 3.1 status ranges are
  supported; 3.0 ranges are rejected. Non-JSON-only content is recorded with a
  warning and no schema. `headers` and `links` are not mapped.- Translates response schemas descriptively; the compiler itself applies no validator, and `@chainmcp/executor` enforces the compiled schema at runtime when `validateResponses` is enabled (`warn` by default, `enforce` optional): local `$ref`s are resolved, 3.0 nullability is translated,
  `writeOnly` properties are omitted, and composition keywords such as
  `oneOf`, `anyOf`, and `not` are preserved.
- Preserves security schemes and OR/AND requirement structure, and derives an
  explicit `authentication` policy per operation: OR alternatives, AND scheme
  sets, copied credential metadata, sorted/deduplicated scopes, and preserved
  anonymous alternatives. It rejects scopes on non-OAuth/OIDC schemes. It does
  not enforce the policy or inject credentials yet.
- Emits `sourceHash`, `contractRevision`, a deterministic manifest with
  `toolsetHash` and per-tool hashes, and `diffManifests()` for regeneration
  comparisons.

The compiler output is operation metadata (`CompiledOperation`).
`@chainmcp/executor` converts it into runnable `ToolDefinition`s with bounded
Node HTTP/HTTPS, exact host allowlisting, private/metadata range blocking, DNS
pinning, same-host redirect revalidation, response caps, and `context.signal`
binding. Credential injection, authentication enforcement, response
validation, CLI, and generated-server integration remain unimplemented.

## Compilation behavior

The full compiler must:

1. Parse and validate the source document.
2. Resolve local references safely.
3. Enumerate eligible operations.
4. Generate deterministic tool names.
5. Translate supported parameters and request bodies.
6. Generate input validators.
7. Record authentication and operation policies.
8. Emit diagnostics for unsupported or ambiguous constructs.
9. Produce a source hash and compiler version.
10. Bind `context.signal` to generated upstream calls and release executor resources on abort or timeout.

The compiler implements items 1-6 for the documented input subset and items
8-9, and item 7 as unenforced metadata. `@chainmcp/executor` implements item 10
for JSON HTTP operations. Response mapping is descriptive; output validation
and credential injection remain open.

## Initial mapping

| OpenAPI concept        | Intended MCP representation                  |
| ---------------------- | -------------------------------------------- |
| `operationId`          | Preferred tool-name source                   |
| `summary`              | Tool description                             |
| Path parameters        | Required input properties                    |
| Query parameters       | Input properties                             |
| Header parameters      | Policy-controlled inputs                     |
| Request body           | Validated input object                       |
| Security schemes       | Authentication policy                        |
| Response schema        | Output metadata (validation not implemented) |
| Deprecated operation   | Warning or exclusion based on configuration  |
| `nullable: true` (3.0) | `type` union containing `"null"`             |

## Parameter and construct support matrix

| Construct                | Level / Context                  | Supported value(s)          | Unsupported / Ignored behavior           | Strict mode (`strict: true`)  | Permissive mode (`strict: false`)                    |
| ------------------------ | -------------------------------- | --------------------------- | ---------------------------------------- | ----------------------------- | ---------------------------------------------------- |
| `servers`                | Root document                    | String URL array            | Resolved / documented                    | Allowed                       | Allowed                                              |
| `servers`                | Path-item                        | None                        | Overrides base URL                       | `UNSUPPORTED_SERVERS` error   | `UNSUPPORTED_SERVERS` warning                        |
| `servers`                | Operation                        | None                        | Overrides base URL                       | `UNSUPPORTED_SERVERS` error   | `UNSUPPORTED_SERVERS` warning                        |
| `callbacks`              | Operation                        | None                        | Inbound webhooks                         | `UNSUPPORTED_CALLBACKS` error | `UNSUPPORTED_CALLBACKS` warning                      |
| `style`                  | Query parameter                  | `"form"` (default)          | `"deepObject"`, `"spaceDelimited"`, etc. | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `style`                  | Path parameter                   | `"simple"` (default)        | `"matrix"`, `"label"`                    | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `style`                  | Header parameter                 | `"simple"` (default)        | Non-simple styles                        | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `style`                  | Cookie parameter                 | `"form"` (default)          | Non-form styles                          | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `explode`                | Query parameter (`form`)         | `true` (default)            | `false`                                  | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `explode`                | Cookie parameter (`form`)        | `true` (default) or `false` | None                                     | Allowed                       | Allowed                                              |
| `explode`                | Path/Header parameter (`simple`) | `false` (default)           | `true`                                   | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `allowReserved`          | Query parameter                  | `false` (default)           | `true`                                   | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning (treated as default) |
| `allowReserved`          | Path / Header / Cookie           | None                        | Not allowed in OpenAPI                   | `PARAMETER_INVALID` error     | `PARAMETER_INVALID` warning                          |
| `allowEmptyValue`        | Query parameter                  | `false` (default)           | `true`                                   | `PARAMETER_UNSUPPORTED` error | `PARAMETER_UNSUPPORTED` warning                      |
| Unknown parameter fields | Parameter object                 | Standard keys & `x-*`       | Unrecognized keys                        | `PARAMETER_INVALID` error     | `PARAMETER_INVALID` warning                          |

Warnings generated in permissive mode (`strict: false`) are preserved in `result.manifest.warnings` and on each compiled tool's `warnings` array, surviving into `compiled-tools.json` and `chainmcp.manifest.json`.

## Security scheme support matrix

| Scheme Type     | Context / Subtype                  | Supported by Runtime | Unsupported Behavior                                                 | Strict mode (`strict: true`)        | Permissive mode (`strict: false`)     |
| --------------- | ---------------------------------- | -------------------- | -------------------------------------------------------------------- | ----------------------------------- | ------------------------------------- |
| `apiKey`        | `in: header`, `query`, or `cookie` | Yes                  | —                                                                    | Allowed                             | Allowed                               |
| `http`          | `scheme: bearer` or `basic`        | Yes                  | —                                                                    | Allowed                             | Allowed                               |
| `oauth2`        | `clientCredentials` flow           | Yes                  | —                                                                    | Allowed                             | Allowed                               |
| `mutualTLS`     | Client certificates (OpenAPI 3.1)  | No                   | Upstream client certs not supported by executor credential providers | `UNSUPPORTED_SECURITY_SCHEME` error | `UNSUPPORTED_SECURITY_SCHEME` warning |
| `mutualTLS`     | OpenAPI 3.0                        | No                   | Not in OpenAPI 3.0 specification                                     | `SECURITY_SCHEME_INVALID` error     | `SECURITY_SCHEME_INVALID` error       |
| `openIdConnect` | OIDC discovery / token resolution  | No                   | OIDC discovery and dynamic token resolution not implemented          | `UNSUPPORTED_SECURITY_SCHEME` error | `UNSUPPORTED_SECURITY_SCHEME` warning |

Warnings generated in permissive mode are preserved in `result.manifest.warnings`, surviving into `compiled-tools.json` and `chainmcp.manifest.json`.

## Request body media type support matrix

| Media Type                                                     | Kind              | Supported Features                                                                                                                       | Limits & Validation                                                                                                                             | Strict mode                      | Permissive mode                  |
| -------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------- |
| `application/json` (and `*/*+json`)                            | `json`            | Structured JSON objects, arrays, and scalars                                                                                             | Total body capped by `maxRequestBytes` (default 1 MiB)                                                                                          | Allowed                          | Allowed                          |
| `application/x-www-form-urlencoded`                            | `form-urlencoded` | Form encoding, nested objects with `explode: true` (default) or `false`, arrays with `explode: true/false`, percent-encoding             | Total body capped by `maxRequestBytes` (default 1 MiB)                                                                                          | Allowed                          | Allowed                          |
| `multipart/form-data`                                          | `multipart`       | Multi-part framing with unique boundary, per-part `Content-Disposition`, `Content-Type`, text fields, JSON objects, binary base64 decode | Per-part capped by `maxMultipartPartBytes` (default 1 MiB), total capped by `maxRequestBytes` (default 1 MiB); CRLF in names/filenames rejected | Allowed                          | Allowed                          |
| Unsupported media types (e.g. `text/plain`, `application/xml`) | None              | None                                                                                                                                     | Rejected at compile time                                                                                                                        | `REQUEST_BODY_UNSUPPORTED` error | `REQUEST_BODY_UNSUPPORTED` error |

### OpenAPI 3.0 `nullable`

The compiler implements this translation. OpenAPI 3.0 expresses nullability with `nullable: true`, while the runtime validates only the JSON Schema union form (`type: ["string", "null"]`). `auditInputSchema` rejects `nullable` as an unsupported keyword, so an untranslated schema would fail closed at registration with `CONTRACT_INVALID` rather than silently dropping the constraint.

The compiler must translate before auditing:

- `nullable` only takes effect in 3.0 when `type` is present in the same schema object. If `nullable: true` appears without `type`, emit a diagnostic; do not drop it silently.
- `type: T` with `nullable: true` becomes `type: [T, "null"]`.
- When `enum` is present, `null` must be added to the enum as well. The runtime validates `enum` independently of `type`, so `type: ["string", "null"], enum: ["a", "b"]` would reject `null` even though 3.0 defines `nullable` as allowing it. Do not duplicate `null` if already present.
- `nullable` on a schema that also uses `$ref`, `allOf`, or another unsupported construct must produce a diagnostic rather than silently discarding nullability.
- A nullable root schema cannot be exposed as an MCP tool input, because tool arguments must be an object; `@chainmcp/server` rejects non-object root schemas.
- Run `auditInputSchema` on the translated schema and do not emit the tool if the result is unsupported.

Cover the 3.0 and 3.1 forms with fixtures so the two paths are tested separately.

## Unsupported constructs

The compiler must not silently weaken validation when it encounters unsupported schema features. It should fail in strict mode or emit explicit diagnostics in permissive mode.

Current status: the runtime-supported constraints listed above are preserved and enforced. Strict mode (the default) errors and omits the operation for unsupported input annotations such as `contentEncoding` and `contentMediaType`. Permissive mode drops only annotations that can be omitted without changing the supported subset and records a warning. Input `allOf` is flattened when every member is an object schema and merging is semantics-preserving; nested `$ref`s are resolved first. Incompatible or non-object `allOf` members, sibling validation keywords, `not`, conditionals, dependent and pattern schemas, schema-valued `additionalProperties`, tuple/boolean `items`, remote references, and unknown schema keywords remain errors in both modes because dropping or approximating them would accept values the contract rejects. `oneOf`/`anyOf` input parameters are dropped with a warning and the tool is kept with supported parameters.

Asserted `format` values are `date-time`, `date`, `time`, `email`, `hostname`, `ipv4`, `ipv6`, `uri`, and `uuid`. Other format strings are preserved as annotations, matching JSON Schema's default format-annotation behavior. `pattern` uses the linear-time `re2js` engine and is capped at 4,096 characters; invalid or unsupported regular expressions are rejected. `uniqueItems` uses a bounded structural comparison and fails closed when the comparison budget is exceeded.

Response schemas are enforced at runtime, not by the compiler. `@chainmcp/executor` validates upstream responses against the compiled schema when `validateResponses` is enabled, redacting response bodies from logs and error diagnostics. The translation preserves composition and constraints that the runtime validator does not support; those keywords remain metadata and are not enforced. Supporting them must reject or explicitly document them rather than silently ignore them.

Use `auditInputSchema` from `@chainmcp/core` on every generated tool input schema. It returns the same diagnostics the runtime enforces at registration, including stable codes and JSON-path locations. Do not emit a tool while its audit result is unsupported.

## Reference resolution

- Prefer local references in the first implementation.
- Limit document size and reference depth.
- Detect circular references.
- Never fetch arbitrary remote references without explicit network policy.
- Apply SSRF controls to every external fetch.
- Never execute code embedded in descriptions or extensions.

Current status: local `#/...` references only, with per-compile depth, cycle, source-size, and operation-count limits. A remote or non-local reference is `REF_REMOTE_UNSUPPORTED`; the compiler performs no network or filesystem I/O.

## Authentication policies

Each operation receives `authentication: { alternatives, allowsAnonymous }` derived from the resolved operation-level or global `security` list. The top-level array is an OR list; each alternative's `schemes` array is an AND list. Scheme entries copy the credential-relevant definition (API key name/location, HTTP scheme and bearer format, OIDC URL, OAuth2 flows) and required scopes.

- `{}` in a `security` list is an anonymous alternative and sets `allowsAnonymous: true`; it is never dropped.
- An empty or absent `security` list produces `alternatives: []`, `allowsAnonymous: true`.
- Scopes are deduplicated and sorted; scheme names are sorted inside an alternative.
- Non-OAuth/OIDC schemes with non-empty scopes are rejected.
- OAuth2 scopes must be declared by at least one flow; strict mode errors, permissive mode warns and preserves them. OIDC scopes cannot be validated offline.
- The policy is not enforced and no upstream credentials are resolved. `operation.requiredScopes` stays empty because a flat list cannot represent OR/AND semantics.

## Execution

`@chainmcp/executor` maps path, query, header, and cookie inputs, as well as
JSON, form-urlencoded, and multipart request bodies using compiled bindings.
Query arrays are sent as repeated keys; header arrays are comma-joined. Cookie
parameters are validated, formatted with `form` style, and injected into the
`Cookie` header (with transport-owned and credential cookies taking precedence).
Form-urlencoded bodies support `explode: true` (default) and `false` for objects
and arrays. Multipart bodies support text, binary base64 decode, and JSON parts
with part-size caps (`maxMultipartPartBytes`) and total body caps (`maxRequestBytes`).

Outbound controls are mandatory and not configurable per operation:

- HTTPS is the default; plain HTTP requires `allowInsecureHttp`.
- `allowedHosts` is exact. No wildcards, schemes, ports, or paths.
- Every resolved IPv4/IPv6 address must be public; any loopback, private,
  shared, link-local, metadata, multicast, documentation, or reserved answer
  rejects the resolution.
- The chosen address is pinned and the connected peer is checked.
- Redirects stay on the same host, protocol, and port and are re-resolved.
- Response headers and bytes, request bytes, URL length, request headers, and
  total duration are capped.
- `context.signal` aborts the HTTP request; timers and listeners are released.
- No inbound authorization, cookie, or identity header is forwarded. Upstream
  credentials are not implemented yet.

## Tool naming

Names must be deterministic, unique, and compatible with the MCP SDK's validation rules. Resolve collisions predictably and report any renaming.

Current status: `operationId` is preferred, normalized to `[A-Za-z0-9_-]{1,64}` and reported when normalization changes it. Missing IDs fall back to `<method>_<path segments>`. In strict mode a collision is an error and the later operation is omitted; in permissive mode the later operation receives a deterministic numeric suffix and a warning. Collision order follows sorted paths and a fixed method order.

## Testing

Maintain fixtures for:

- Valid OpenAPI 3.0 and 3.1 documents.
- Missing operation IDs.
- Repeated operation names.
- Nested schemas and references.
- Authentication schemes.
- Read and write operations.
- Invalid documents and unsupported schema constructs.

Current fixtures live in `packages/compiler/tests/fixtures/`. The deterministic compiler suite covers both versions, nullable translation, local and circular references, remote-reference refusal, tool-name collisions, security OR/AND structure and authentication policies (including anonymous alternatives, scope validation, OIDC, and mutual TLS), supported and unsupported schema constructs in both modes, parameter/body mapping, `allOf` flattening, response mapping (including `$ref` responses, 3.1 ranges, non-JSON content, and output composition), limits, and manifest diffs. Core tests cover constraint enforcement, Unicode length counting, structural uniqueness, format assertions, and invalid constraint declarations. Executor tests cover destination classification, DNS pinning inputs, request mapping, redirect rules, response caps, JSON handling, timeouts, cancellation, and a local Node HTTP transport; they do not use production endpoints.

The `examples/petstore` project exercises compilation, executor binding, runtime validation, and stdio MCP serving end to end with a deterministic mock upstream. `pnpm conformance:inspector` runs the MCP Inspector CLI against the built example and asserts both `tools/list` and `tools/call`; CI runs that check in a separate Node.js 22.19.0 job.

Document actual compatibility based on tests rather than assumptions.
