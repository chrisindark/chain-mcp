# ADR 0038 — Curated multi-spec tool bundles

- **Status:** accepted
- **Date:** 2026-12-14 (accepted 2026-12-15)
- **Related:** ADR 0026 (dynamic gateway), ADR 0029 (declarative admin), ADR 0030 (descriptor persistence and rollback), ADR 0031 (storage package), ADR 0035 (shared contract revision identity), ADR 0037 (persisted shared contract revision registry), Milestone 13 (Web Studio), Milestone 14 (eject, meta-MCP, HITL proposals)

## Context

Compilation is one spec in, one contract out. A contract compiles to every
operation in the document, and curation is a per-contract `tools.exclude` list
(`POST /api/v1/tenants/{tenant}/contracts/{contract}/curate`, the Studio
**Tools & Curation** panel, and `chainmcp_curate_tool` in the meta-MCP server).
`chainmcp eject` then turns **one** curated contract into a standalone server.

That model breaks down for the user we actually target. A coding agent is
better served by a deliberately small, coherent tool surface — a dozen
operations across several APIs — than by the raw union of every endpoint in
every spec. Today that user must:

1. hand-place each OpenAPI document and a config entry before Studio can see it —
   there is no spec intake in the UI;
2. curate each contract separately, with no view of the union;
3. accept the gateway's contract namespacing rather than a single named surface;
4. and, to ship it to an agent, `eject` one contract at a time and merge the
   results by hand.

Nothing in the architecture prevents the missing piece: a **bundle** — a
named, revisioned selection of tools drawn from several contracts, served as
one contract. What is missing is the object, its identity, its guardrails, and
the surface to build it.

Constraints that shape the decision:

- Handlers are closures and upstream credentials are replica-local; ADR 0037
  already established that control-plane records must never contain them.
- Content-addressed revision IDs (ADR 0035) are what allow replicas and cache
  entries to agree, so a bundle needs the same property.
- A bundle must not become a way to widen network access. Destination policy
  is an allowlist per contract; a composition feature that merged allowlists
  would silently defeat SSRF protection.
- Curation writes are cached never, and mutations must never be introduced into
  a cache-eligible bundle tool (the existing invariant on `ToolRuntime`).

## Decision

Introduce **curated bundles** as first-class control-plane objects in
`@chainmcp/admin` and `@chainmcp/gateway`, served by the existing runtime.

### The bundle object

A bundle is tenant-scoped and consists only of discovery metadata:

- `id` — operator-supplied stable name, unique per tenant.
- `sources[]` — `{ contract, tool, revisionId? }` references. Absent
  `revisionId` means "the active revision at resolution time"; a pin is
  recorded on publish so the bundle is reproducible.
- `tools[]` — the resolved selection, each with optional `name` override,
  `prefix`, `description` override, `projection`, and `cache` policy. Defaults
  are inherited from the source tool, never invented.
- `limits` — `maxTools`, and the inherited per-contract request/response limits.
- `revisionId` — content digest over the resolved selection, overrides, and the
  sorted set of source revision IDs, following ADR 0035's scheme.
- lifecycle `status` — `draft | proposal | active | superseded | disabled`,
  reusing the descriptor revision and HITL proposal machinery (ADR 0030,
  Milestone 14).

A bundle persists no handlers, no credential providers, no tool arguments, and
no results. It is a `StoredContractRevision`-shaped record with references
instead of executions, stored through the existing
`DescriptorRevisionStore` / `RevisionStore` layers.

### Resolution and serving

- **Derived contract.** The gateway materializes an active bundle as a contract
  named `bundle:<id>` in the local `ContractRegistry`. Each bundle tool
  delegates to the already-registered handler of its source
  `(contract, tool)`; a bundle can only be served while every pinned source
  revision is materialized locally. A missing source is reported as
  `BUNDLE_SOURCE_MISSING` on publish and skipped with a warning on serve, never
  silently substituted with a different revision.
- **Tool naming.** The visible name is `prefix ? prefix + "__" + name : name`.
  Collisions are rejected at publish with `TOOL_NAME_COLLISION` — the same
  check `ContractRegistry` already applies. There is no automatic suffixing,
  because a stable name is the contract with the agent.
- **Destination policy is intersected, not merged.** The bundle's effective
  allowlist is the intersection of the source contracts' allowlists, and only
  hosts used by the selected tools need to survive. A bundle therefore can
  never reach a host its sources could not, and publishing surfaces the
  reduced allowlist so the operator sees the effect. Empty intersection fails
  closed with `DESTINATION_INVALID`.
- **Rate limiting and authorization.** Inbound scope checks and rate limits
  apply exactly as they do on the source contract; required scopes are the
  union of the selected tools' scopes, surfaced at publish so an operator sees
  the widening before it ships.
- **Mutations stay uncacheable.** A bundle tool inherits `cacheEligible` from
  its source and the runtime keeps the existing "no cache on mutation methods"
  rule; publish rejects a bundle that sets `cache` on a tool whose HTTP method
  is `POST`/`PUT`/`PATCH`/`DELETE`.
- **Guardrail: a bundle is small.** `maxTools` defaults to 40, publishes above
  it fail (`BUNDLE_TOO_LARGE`), and a bundle with zero selected tools fails
  (`BUNDLE_EMPTY`). The point of the feature is a finite, reviewable surface;
  a bundle that reproduces the whole spec is a misconfiguration.
- **Revisions and rollback.** Publishing writes an immutable bundle revision and
  moves the active pointer; rollback re-points to a prior revision. With shared
  storage enabled this converges across replicas through ADR 0037's sync path
  with no new mechanism. Handlers are still re-resolved locally.

### Spec intake

Studio gains intake so a bundle can be built from documents the operator
supplies rather than from config entries only:

- `POST /api/v1/tenants/{tenant}/specs` accepts an OpenAPI document as an
  upload, a pasted body, or a URL, compiles it through `@chainmcp/compiler` in
  strict mode, and records a draft contract plus its compiled tool summaries.
- Intake never executes anything and never fetches a URL outside the
  destination policy; a remote fetch uses the existing spec loader with its
  size cap, timeout, and SSRF checks.
- A spec that fails strict compilation returns diagnostics verbatim and is not
  recorded. Permissive compilation is an explicit request, and skipped
  parameters keep their existing warnings.
- The compiled tool summaries are stored as metadata. Recompilation on serve is
  not required for the bundle selection view, but publishing a bundle still
  requires the executable revision to be materialized in the serving process.

### Studio UI counterpart

The bundle workflow is a first-class panel, not a modal on the curation table:

1. **Sources** — drop or paste specs, see each compiled contract's status,
   revision, and operation count; remove a draft source.
2. **Operation inventory** — one searchable table over all selected sources,
   grouped by contract and spec tag, showing method, path, description quality,
   and whether an identical `method + path` already exists in another source
   (duplicate detection, collapsed by default).
3. **Composer** — check operations into a bundle, then rename or prefix them,
   set per-tool projection and cache policy, and see a live preview of the exact
   `tools/list` the agent will receive.
4. **Budget** — a persistent counter against `maxTools`, plus an estimated
   context cost for the bundle's tool declarations using the configured
   tokenizer, so "smaller and more usable" is visible rather than asserted.
5. **Publish** — shows the resolved revision ID, the intersected destination
   allowlist, the union of required scopes, and the projected name collisions;
   then publishes directly or as a HITL proposal for approval (reusing the
   existing proposal diff and savings view).
6. **Export** — snippets and `eject` scoped to the bundle, so the agent-facing
   configuration is for the bundle endpoint, not for a whole contract.

Every panel calls only the documented `/api/v1` routes, so all of this remains
scriptable without the UI.

## Alternatives considered

- **Store a merged OpenAPI document per bundle.** Rejected: it duplicates the
  contract, severs the link to per-source revisions and their policies, and
  makes an upstream spec change silently stale inside a "bundle source".
- **Recompile sources at bundle-publish time.** Rejected: it turns the gateway
  into a compiler queue, requires every replica to hold every source document,
  and still cannot reconstruct code-first or proxy tools.
- **A separate bundle server process.** Rejected: it would duplicate the
  runtime, the auth/rate-limit/cache policy, and the revision machinery for no
  capability gain.
- **Express bundles as another gateway contract with a shared `tools.include`
  filter over all contracts.** Rejected: the filter has no place to express
  renames, per-tool policy, pinned revisions, or the cross-contract target
  budget, and it would silently follow a source contract's active revision.
- **Let a bundle widen destination policy.** Rejected on SSRF grounds; see the
  intersection rule above.

## Consequences

- A user can take several OpenAPI documents, choose a small set of operations
  across them, and publish one named, revisioned MCP surface — plus a matching
  Studio workflow and a bundle-scoped export.
- Bundles add a resolution step: publish validates that sources exist and that
  names, scopes, and destination policy compose. Serving a bundle whose source
  revision is absent degrades with an explicit warning instead of guessing.
- The control plane gains a second derived object. It reuses ADR 0030/0035/0037
  revisions rather than inventing a store, and remains metadata-only.
- Replicas still cannot execute another process's handlers, so a bundle is
  **servable only where its sources are materialized**. This is the same
  boundary ADR 0037 records, extended to composition; it is documented rather
  than hidden.
- `tools/list` pagination, output projection, JSON navigation, and handles all
  apply to bundle tools unchanged because they are ordinary contract tools at
  execution time.
- Existing per-contract curation, `eject`, and meta-MCP tools keep working; a
  bundle is additive.

## Security implications

- **No secrets, no code.** Bundle records carry tool summaries and policy only.
  Handlers and credential providers stay process-local, exactly as in ADR 0037.
- **No policy widening.** Destination allowlists intersect; required scopes are
  the union and are shown before publish; neither can be broadened silently by
  composition.
- **No cached writes.** `cache` on a mutation-method tool is rejected at
  publish, and the runtime keeps its independent eligibility check.
- **Tenant boundary.** Bundles are tenant-scoped, and tenant-scoped routes check
  the token's tenant scope before lookup. A bundle can only reference source
  contracts in its own tenant.
- **Spec intake is untrusted input.** Uploads are size-capped, parsed with the
  existing prototype-pollution-safe compiler, never executed, and remote
  fetches obey the destination policy. Compiler diagnostics are returned as
  data, never as HTML.
- **No credential echo.** Published bundle previews, diffs, and snippets pass
  through `redactConfigSecrets` like the existing Studio surfaces.

## Implementation note (2026-12-15)

The bundle core is implemented in `@chainmcp/gateway` and `@chainmcp/admin`:

- `DynamicGateway.publishBundle` resolves the selection through
  `resolveBundleSelection`, materializes `bundle:<id>` as an ordinary
  content-addressed contract revision (so revisions, activation, disable,
  rollback, audit and shared-store persistence reuse the existing revision
  machinery), and persists the bundle definition as `metadata.bundle`.
- Guardrails fail closed with `BUNDLE_EMPTY`, `BUNDLE_TOO_LARGE`,
  `BUNDLE_SOURCE_MISSING`, `TOOL_NAME_COLLISION`, and `DESTINATION_INVALID`.
  A bundle cannot nest another bundle (`POLICY_VIOLATION`).
- Destination allowlists are intersected across the selected source revisions
  (all hosts of each selected source, not only hosts used by the selected
  operations), and required scopes are the union. Limits take the tightest
  value across sources.
- The admin API exposes the bundle routes listed in
  `packages/admin/API.md`. There is no separate bundle store: bundle revisions
  live in the gateway registry and its `RevisionStore`.
- Narrowing: a per-tool `cache` override is accepted only when the source tool's
  HTTP method is known to be read-only (`get`, `head`, `options`). OpenAPI
  contracts published with `source` record every operation's method in
  `metadata.operationMethods`, and descriptor-backed contracts carry it in
  `metadata.descriptorSet`; other tools reject a cache override because a
  mutation cannot be ruled out.
- Spec intake is implemented as `POST /api/v1/tenants/{tenant}/specs`
  (`packages/admin/src/api.ts`, tests in `packages/admin/tests/specs.test.ts`).
  It accepts JSON `content` (pasted body) or `url`, or a multipart `file`
  upload, compiles with `@chainmcp/compiler` (strict by default; explicit
  `strict: false` is permissive), returns diagnostics verbatim on `422`, and
  records a non-active draft revision for an already-bound contract with the
  compiled tool summaries in `metadata`. URL fetches use the shared
  `loadSpec` loader now exported by `@chainmcp/executor` (10 s timeout, 10 MiB
  cap, redirect/DNS pinning and SSRF checks), and every hop is constrained to
  the binding's destination policy host, scheme, and port. The gateway
  `publishContract` now accepts `strict` so permissive draft revisions compile
  with the same mode intake validated.
- The remaining surfaces are implemented in the P1-10 completion:
  `bundle:<id>` candidates carry `metadata.proposal` for HITL proposals with
  diff/savings, approve, and reject (`rejected` is a terminal revision status);
  the Studio **Bundles** panel covers spec intake (paste/URL/file), sources,
  cross-source operation inventory with duplicate detection, composer with
  rename/prefix/projection/cache, exact declaration preview and token cost,
  direct or proposal publish, revisions/rollback/disable, proposal review, and
  bundle snippets; `GET .../bundles/{id}/snippets` and
  `chainmcp eject --bundle <id>` are bundle-scoped exports; and the meta-MCP
  server exposes `chainmcp_list_bundles`, `chainmcp_get_bundle`,
  `chainmcp_publish_bundle`, and `chainmcp_manage_bundle`. See P1-10 in
  `PRIORITIES.md`.

## Follow-up actions

- Implement the bundle object and resolution in `@chainmcp/admin` +
  `@chainmcp/gateway`, then the Studio panels, as one bounded priority.
- Decide whether bundles may reference `proxy` contracts (ADR 0033) whose
  upstream is another MCP server; the resolution rule is the same, but the
  policy intersection needs a defined meaning for MCP transports.
- Consider a bundle-level `tools/list` budget assertion in CI so a published
  bundle cannot grow past its review size unnoticed.
- Revisit multi-bundle serving limits (`maxBundles`) once real deployments show
  how many surfaces one gateway needs to host.
