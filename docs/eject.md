# Ejecting a Gateway Contract to a Standalone Server

`chainmcp eject` turns a contract that was staged and curated in the dynamic
gateway into a self-contained MCP server project. `chainmcp export
--from-gateway` delegates to the same workflow.

The difference from a plain `chainmcp export` is where the tool list comes
from. A normal export compiles an OpenAPI spec or copies a code-first project.
`eject` reads the **active revision** recorded in `@chainmcp/storage`, so the
ejected server matches the tool set and policies that agents were actually
calling through the gateway, including tools that were disabled or excluded
during curation.

## Quick start (clone path)

```bash
# From the repository root, with a gateway config that has a `petstore` contract
node packages/cli/dist/bin.js eject \
  --config ./gateway.config.yaml \
  --contract petstore \
  --output ./petstore-server \
  --local-deps "$PWD"

cd petstore-server
pnpm install
pnpm build
pnpm start
```

All options are listed in [Options](#options) below. The same project can be
built into a container with the generated `Dockerfile`.

## Where the tool list comes from

Resolution runs in this order:

1. **Active storage revision.** If `--storage-path` is given, a
   `SqliteStorageDriver` is opened at that path. Otherwise, the `storage`
   block from the loaded configuration is used when `enabled: true`. The
   command calls `StorageDescriptorRevisionStore.getActive(tenant, contract)`
   and uses the descriptors and `revisionId` of the active revision.
2. **Inline descriptors.** When no revision is found, descriptors embedded on
   the contract (`descriptors`, or `metadata.descriptors`) are used.
3. **Compiled contract source.** When there are still no descriptors, the
   contract's `spec` (or `source`) file is compiled with
   `compileOpenApi({ strict: true })` and each compiled operation becomes a
   descriptor.

A storage read failure is **not** fatal: the command falls back to steps 2 and 3. That keeps ejection working when the database is locked or unreachable, but
it also means a wrong `--tenant`/`--contract` pair, or an unreachable storage
path, can silently eject a compiled spec instead of the active revision.
Compare the printed `Contract revision:` line with the revision you expect
(`dset_...`) before shipping an ejected server. If no revision and no valid
source exist, the command fails with
`No active or valid tool descriptors found for contract '<name>'`.

## Contract selection and tenants

- With one contract in the config, it is selected automatically.
- With several, `--contract <name>` is required; the error lists the available
  names.
- `--tenant` defaults to the contract's `tenantId`, then to `default`. The
  tenant selects which active revision is read from storage.

Configuration discovery without `--config` tries `gateway.config.yaml`,
`gateway.config.yml`, `chainmcp.gateway.yaml`, `chainmcp.gateway.yml`,
`chainmcp.config.yaml`, then `chainmcp.config.yml` in the working directory. A
file is treated as a gateway config when it has a top-level `contracts` key or
the filename contains `gateway`.

## Curation is applied, not just copied

Before anything is written, descriptors are filtered:

- `enabled: false` tools are dropped.
- Contract `tools.exclude` names are dropped.
- When `tools.include` is present, only those names survive.

If nothing remains, ejection fails with
`Contract '<name>' has no active tools after curation pruning.` rather than
emitting an empty server.

Surviving descriptors are re-parsed with `parseDeclarativeToolDescriptor` and
their policies are carried into the compiled operations: read-only cache
policy, output field projection, `timeoutMs`, and required runtime scopes.
An invalid descriptor or an unsafe policy fails the ejection instead of
writing a server that would fail at startup.

## Destination policy and SSRF

The ejected config keeps the contract's destination policy, and it is
validated before any file is written:

- `baseUrl` must be present and must be `https:` or `http:`.
- Plain `http:` is rejected unless the config sets
  `security.allowInsecureHttp: true` or the host is loopback
  (`localhost`, `127.0.0.1`, `::1`, `*.localhost`).
- `allowedHosts` is the union of the configured hosts and the `baseUrl`
  hostname, lowercased and sorted. The generated server enforces that
  allowlist at invocation time, so ejection cannot widen SSRF reach.

A failure aborts with
`Destination policy error for contract '<name>': ...` and no directory is
created.

## What gets written

The output directory defaults to `./<contract>-server` and must be absent or
empty unless `--force` is passed.

| File                          | Purpose                                                            |
| :---------------------------- | :----------------------------------------------------------------- |
| `descriptors.json`            | Pinned, curated descriptor set (the manifest's source hash input)  |
| `chainmcp.manifest.json`      | Generation manifest with tool count, hashes, and contract revision |
| `chainmcp.config.yaml`        | Standalone server config with the curated destination policy       |
| `compiled-tools.json`         | Compiled tools artifact at the project root                        |
| `dist/compiled-tools.json`    | The same artifact at the path verified at startup                  |
| `package.json`                | Project metadata and dependencies                                  |
| `pnpm-workspace.yaml`         | Only with `--local-deps`; overrides `@chainmcp/*` to `file:` specs |
| `tsconfig.json`               | Base TypeScript config                                             |
| `tsconfig.build.json`         | Build config emitting `dist/`                                      |
| `src/server.ts`               | Verified-startup server entrypoint                                 |
| `src/tools.ts`                | Blank placeholder for later code-first additions                   |
| `Dockerfile`                  | Node 22 Alpine image with a `/health` healthcheck                  |
| `.dockerignore`, `.gitignore` | Ignore files                                                       |
| `README.md`                   | Project README with the pinned revision and tool count             |

The generated `package.json` has no `@chainmcp/gateway` or `@chainmcp/admin`
dependency; the ejected server is a normal generated server and verifies its
manifest at startup exactly like one produced by `chainmcp build` (see
[Generated Servers](./generated-servers.md)). No credential material is
written: descriptors reference auth schemes by name, and the deployment
supplies credentials through the generated server's configuration.

With `--check`, the command recompiles the operations and compares the
recomputed manifest with the emitted one, printing
`Reproducibility: verified` on success and failing the command on any
mismatch.

## Options

| Option                 | Meaning                                                             |
| :--------------------- | :------------------------------------------------------------------ |
| `--config <path>`      | Gateway or server config; discovered when omitted                   |
| `--contract <name>`    | Contract to eject (required when the config has several)            |
| `--tenant <id>`        | Tenant for the active revision lookup (default: contract tenant)    |
| `--storage-path <dir>` | SQLite storage file holding descriptor revisions                    |
| `--output <dir>`       | Target project directory (default: `./<contract>-server`)           |
| `--local-deps <path>`  | Link `@chainmcp/*` from a cloned repository as `file:` dependencies |
| `--workspace-deps`     | Use `workspace:*` dependencies (project inside this monorepo)       |
| `--force`              | Write into a non-empty target directory                             |
| `--check`              | Verify deterministic reproducibility                                |
| `--transport <type>`   | `stdio` (default) or `http` for the generated config                |

`--local-deps` and `--workspace-deps` are mutually exclusive; passing both is
an error.

## Output

On success the command prints the ejected contract, output directory, number of
files written, contract revision, compiled tool count, and (with `--check`)
the reproducibility result. On failure it prints one line starting with
`Eject failed:` and exits non-zero.

## Limits

- Eject needs a gateway or server configuration; there is nothing to eject
  from a proxy session. Proxy-mode tools discovered from external MCP servers
  are not descriptor revisions, so they are not part of this workflow.
- The storage fallback described above is silent by design. Ejection proves
  which revision it used only through the printed `Contract revision:` value.
- The ejected project is a snapshot. Later curation in Studio or the gateway
  does not propagate; re-run `chainmcp eject` to pick up a newer revision.
- Only the curated tool set, destination policy, and per-tool policies are
  exported. Runtime decisions that live outside the descriptor (rate limits,
  inbound auth, caching backend) come from the generated config, not the
  gateway's runtime state.
