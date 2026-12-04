# Agent-Assisted Operations (`agent-server`, `diagnostics`, `proposals`)

ChainMcp ships three CLI surfaces for coding agents and the operators who
supervise them:

- **`chainmcp agent-server`** starts a Meta-MCP server whose tools inspect,
  test, curate, and publish ChainMcp contracts.
- **`chainmcp diagnostics`** turns persisted telemetry into optimization hints.
- **`chainmcp proposals`** is the terminal side of the human-in-the-loop
  approval gate: list, diff, approve, or reject the revisions agents propose.

All three commands accept `--config <path>` and otherwise search for a
configuration file from the working directory (gateway candidates first, then
the standard server config). They print human-readable output by default and
`--json` where noted, and exit `0` on success and `1` on failure.

---

## `chainmcp agent-server`

The Meta-MCP server exposes ChainMcp lifecycle actions as MCP tools so an agent
(Claude, Cursor, Gemini, or any MCP client) can inspect and curate tools without
shelling out to the CLI.

```bash
# stdio (default), for an MCP client that launches the process
chainmcp agent-server --config gateway.config.yaml

# HTTP, for clients that connect to a URL
chainmcp agent-server --config gateway.config.yaml --transport http --port 3333
```

The command starts an MCP server over stdio by default or streamable HTTP with
`--transport http`. With HTTP the default bind is `127.0.0.1:3333`.

### Options

| Option                  | Meaning                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `--config <path>`       | Gateway or server configuration file.                                                         |
| `--transport <type>`    | `stdio` (default) or `http`.                                                                  |
| `--port <number>`       | HTTP port (default `3333`).                                                                   |
| `--host <string>`       | HTTP host (default `127.0.0.1`).                                                              |
| `--tenant <id>`         | Restrict the server to one tenant; the runtime tenant is `default` otherwise.                 |
| `--token <token>`       | Admin bearer token for the internal `DeclarativeAdmin`; falls back to `CHAINMCP_ADMIN_TOKEN`. |
| `--require-approval`    | Route agent mutations through proposals (default `true`).                                     |
| `--no-require-approval` | Publish agent mutations directly, bypassing the approval gate.                                |

A supplied token must be at least 16 characters. When no token is supplied the
server generates a 32-hex-character token in memory; it is used only inside the
process and is not printed.

### What it loads

With a gateway config, each contract destination becomes an admin contract
binding (tenant, contract name, base URL, allowed hosts, limits), and the
configured `storage` block selects the persistence driver. With a server config,
the single contract's base URL, allowed upstream hosts, and tenant become the
only binding. When storage is disabled or absent the server falls back to the
in-memory driver.

Tool curation performed through the Meta-MCP server is written back to the
configuration file (`onConfigSync`) when a config path is known.

### Meta-MCP tools

The server registers 14 tools:

| Area        | Tools                                                                                |
| ----------- | ------------------------------------------------------------------------------------ |
| Contracts   | `chainmcp_list_contracts`, `chainmcp_inspect_contract`, `chainmcp_inspect_tools`     |
| Curation    | `chainmcp_curate_tool`, `chainmcp_configure_projection`, `chainmcp_configure_cache`  |
| Testing     | `chainmcp_test_tool`, `chainmcp_compile_spec`                                        |
| Revisions   | `chainmcp_publish_revision`, `chainmcp_list_revisions`, `chainmcp_rollback_revision` |
| Diagnostics | `chainmcp_get_diagnostics`                                                           |
| Proposals   | `chainmcp_submit_proposal`, `chainmcp_list_proposals`                                |

### Approval gate

With approval required (the default), the mutating tools — curation, projection,
cache, publish, and rollback — do not change the active runtime. They create a
draft revision that waits for an operator, visible in Web Studio or through
`chainmcp proposals`. `--no-require-approval` publishes directly and is intended
for trusted, single-operator loops.

### Security posture

- The HTTP transport binds to loopback by default and starts with
  `allowUnauthenticatedHttp: true`, so the MCP endpoint itself has no inbound
  authentication. Do not expose it beyond loopback; treat a wider bind as
  putting an unauthenticated control surface on the network.
- The admin token and the MCP caller identity are separate from any upstream API
  credentials. Upstream credentials stay in configuration and are never returned
  by Meta-MCP tools.
- Meta-MCP tools run through the same bounded executor, SSRF destination policy,
  and redaction paths as the rest of ChainMcp.

---

## `chainmcp diagnostics`

`diagnostics` reads the telemetry ring buffer from the configured storage driver
and returns ranked optimization hints.

```bash
chainmcp diagnostics --config gateway.config.yaml --window 24h
chainmcp diagnostics --tenant acme --contract payments --json
```

### Options

| Option                        | Meaning                                                                    |
| ----------------------------- | -------------------------------------------------------------------------- |
| `--config <path>`             | Configuration file (required to resolve storage).                          |
| `--tenant <id>`               | Only analyze one tenant.                                                   |
| `--contract <name>`           | Only analyze one contract.                                                 |
| `--tool <name>`               | Only analyze one tool.                                                     |
| `--window <duration>`         | Lookback window (`30m`, `1h`, `24h`, `7d`, or milliseconds); default `1h`. |
| `--token-bloat-threshold <n>` | Minimum tokens per call before a response is flagged.                      |
| `--json`                      | Emit the full `DiagnosticReport` instead of a summary.                     |

The analyzer surfaces four hint families: token bloat, cache opportunities,
slow upstreams, and error rates. Each hint names the tool and contract and
carries a recommendation — an `outputFields` projection, a `cacheTtlSeconds`, or
a `timeoutMs` — that an agent can turn into a proposal.

### What telemetry it can see

The command reads only what is persisted for the configured storage driver.
SQLite keeps events across processes and restarts; the in-memory driver sees
only events written in the same process and normally yields an empty report.
Tool descriptors come from both the configured contracts and the active stored
revisions, so policy fields (cache TTL, token budget, projection, timeout) are
included in the analysis.

---

## `chainmcp proposals`

`proposals` is the operator's terminal interface to the HITL gate.

```bash
chainmcp proposals list --config gateway.config.yaml
chainmcp proposals diff dset_abc123 --config gateway.config.yaml
chainmcp proposals approve dset_abc123 --comment "verified in staging"
chainmcp proposals reject dset_abc123 --reason "too aggressive"
```

| Subcommand             | Behaviour                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| `list` (default)       | Lists pending proposals with creator, age, tool count, reason, and estimated token savings. |
| `diff <revisionId>`    | Shows per-tool changes (enabled, projection, cache TTL) and estimated savings per call.     |
| `approve <revisionId>` | Publishes the proposal through the admin approval path with the operator comment.           |
| `reject <revisionId>`  | Marks the proposal rejected and leaves the active revision untouched.                       |

A bare `dset_...` argument is treated as `diff`. Revision IDs can be filtered
with `--tenant` and `--contract`, and `--json` returns the raw result objects
(including the full diff record) for scripting.

Approval is atomic: the command publishes the proposed descriptor set as a new
active revision that can be rolled back like any other revision. Rejection never
mutates the live toolset.

### Storage requirement

Proposals live in the descriptor revision store. With storage disabled the
command runs against an empty in-memory store, so `list` is empty and there is
nothing to approve. Enable the SQLite storage driver in the gateway config to
share proposals between the agent server, Web Studio, `proposals`, and a
running gateway.

---

## Related reading

- **[Declarative Admin](./declarative-admin.md):** the API and console behind
  these commands.
- **[Web Studio](./studio.md):** the browser surface for the same proposals and
  diagnostics.
- **[Analytics, Logging & Tracing](./analytics.md):** the telemetry these hints
  are derived from.
- **[Field Projection & Token Budgets](./field-projection.md):** the projection
  changes agents propose.
