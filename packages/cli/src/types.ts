import type { Readable, Writable } from "node:stream";
import type { DiagnosticReport } from "@chainmcp/analytics";
import type {
  CompileDiagnostic,
  CompileManifest,
  CompileResult,
  ContractChange,
} from "@chainmcp/compiler";
import type { ChainMcpConfig, SecretResolutionSource } from "@chainmcp/config";
import type { ToolDefinition } from "@chainmcp/core";
import type { CompiledToolsArtifact } from "./manifest.js";

export type { LoadSpecOptions, LoadedSpec } from "./spec-loader.js";

export interface ManifestToolEntry {
  name: string;
  hash: string;
}

/**
 * Portable generation manifest emitted in `chainmcp.manifest.json`.
 * Pinned to compiler and generator versions, with deterministic hashes.
 */
export interface ProjectManifest {
  manifestVersion: 1;
  generatorVersion: string;
  compilerVersion: string;
  openapiVersion?: string | undefined;
  projectName: string;
  contractRevision?: string | undefined;
  sourceHash: string;
  toolsetHash: string;
  toolCount: number;
  tools: readonly {
    name: string;
    hash: string;
  }[];
  warnings?: readonly CompileDiagnostic[];
  /**
   * Integrity metadata for emitted build artifacts. Generated servers verify
   * this before registering tools so a stale or modified artifact fails fast.
   */
  artifacts?:
    | {
        compiledTools: CompiledToolsArtifact;
      }
    | undefined;
  generatedAt: string;
}

export interface InitOptions {
  spec?: string | undefined;
  output?: string | undefined;
  name?: string | undefined;
  baseUrl?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  blank?: boolean | undefined;
  force?: boolean | undefined;
  /** Override the generator version (tests and embedders only). */
  version?: string | undefined;
  /** Keep `workspace:*` specifiers for projects inside the monorepo. */
  workspaceDependencies?: boolean | undefined;
  /** Explicit path to a cloned ChainMcp repository for `file:` dependencies. */
  localDeps?: string | undefined;
  cwd?: string | undefined;
}

export interface InitResult {
  ok: boolean;
  projectName: string;
  projectDir: string;
  specPath: string;
  configPath: string;
  toolCount: number;
  createdFiles: readonly string[];
  error?: string | undefined;
}

export interface ConfigExplainOptions {
  config?: string | undefined;
  cwd?: string | undefined;
  /** Environment source for `${VAR}` resolution. Defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface ConfigExplainResult {
  ok: boolean;
  configPath?: string | undefined;
  /** Resolved configuration with all credential fields redacted. */
  config?: unknown;
  /** Value-free provenance for every designated secret field. */
  secretSources?: readonly SecretResolutionSource[] | undefined;
  error?: string | undefined;
}

export interface ValidateOptions {
  config?: string | undefined;
  spec?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  strict?: boolean | undefined;
  requireContract?: boolean | undefined;
  tools?: readonly ToolDefinition[] | undefined;
  cwd?: string | undefined;
}

export interface ValidateResult {
  ok: boolean;
  contractKind?: "openapi" | "code-first" | undefined;
  entrypointPath?: string | undefined;
  config?: ChainMcpConfig | undefined;
  configPath?: string | undefined;
  specPath?: string | undefined;
  specContent?: string | undefined;
  resolvedSource?: string | undefined;
  specBytes?: number | undefined;
  contractRevision?: string | undefined;
  sourceHash?: string | undefined;
  toolsetHash?: string | undefined;
  toolCount: number;
  toolNames: readonly string[];
  manifest?: CompileManifest | undefined;
  compiled?: CompileResult | undefined;
  diagnostics: readonly CompileDiagnostic[];
  error?: string | undefined;
}

export interface BuildOptions {
  config?: string | undefined;
  spec?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  requireContract?: boolean | undefined;
  tools?: readonly ToolDefinition[] | undefined;
  outDir?: string | undefined;
  strict?: boolean | undefined;
  check?: boolean | undefined;
  cwd?: string | undefined;
}

export interface BuildResult {
  ok: boolean;
  outDir: string;
  manifestPath: string;
  manifest: ProjectManifest;
  toolCount: number;
  verifiedReproducible?: boolean | undefined;
  error?: string | undefined;
}

export type DiffFailOn = "breaking" | "breaking+potential" | "none";

export interface DiffOptions {
  config?: string | undefined;
  spec?: string | undefined;
  against?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  failOn?: DiffFailOn | undefined;
  failOnBreaking?: boolean | undefined;
  json?: boolean | undefined;
  cwd?: string | undefined;
}

export interface DiffResult {
  schemaVersion: 1;
  ok: boolean;
  contractRevision: string;
  sourceHash: string;
  toolsetHash: string;
  hasChanges: boolean;
  hasBreakingChanges: boolean;
  hasPotentiallyBreakingChanges: boolean;
  summary: {
    breaking: number;
    potentiallyBreaking: number;
    nonBreaking: number;
  };
  addedTools: readonly string[];
  removedTools: readonly string[];
  changedTools: readonly string[];
  unchangedTools: readonly string[];
  changes: readonly ContractChange[];
  breaking: readonly ContractChange[];
  potentiallyBreaking: readonly ContractChange[];
  nonBreaking: readonly ContractChange[];
  error?: string | undefined;
}

export interface ServeOptions {
  config?: string | undefined;
  spec?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  requireContract?: boolean | undefined;
  tools?: readonly ToolDefinition[] | undefined;
  port?: number | undefined;
  host?: string | undefined;
  path?: string | undefined;
  baseUrl?: string | undefined;
  tenantId?: string | undefined;
  allowUnauthenticatedHttp?: boolean | undefined;
  cwd?: string | undefined;
  stdin?: Readable | undefined;
  stdout?: Writable | undefined;
  signal?: AbortSignal | undefined;
}

export interface ServeResult {
  ok: boolean;
  serverName: string;
  toolCount: number;
  url?: URL | undefined;
  close(): Promise<void>;
  closed: Promise<void>;
}

export interface GatewayServeOptions {
  config?: string | undefined;
  transport?: "stdio" | "http" | undefined;
  port?: number | undefined;
  host?: string | undefined;
  path?: string | undefined;
  tenantId?: string | undefined;
  allowUnauthenticatedHttp?: boolean | undefined;
  cwd?: string | undefined;
  stdin?: Readable | undefined;
  stdout?: Writable | undefined;
  signal?: AbortSignal | undefined;
}

export interface GatewayServeResult {
  ok: boolean;
  serverName: string;
  contractCount: number;
  totalToolCount: number;
  url?: URL | undefined;
  close(): Promise<void>;
  closed: Promise<void>;
}

export interface GatewayRevisionCommandOptions {
  action?: "list" | "activate" | "rollback" | "disable" | undefined;
  config?: string | undefined;
  tenantId?: string | undefined;
  contract?: string | undefined;
  revisionId?: string | undefined;
  json?: boolean | undefined;
  cwd?: string | undefined;
  io?: CliIo | undefined;
}

export interface GatewayRevisionCommandResult {
  readonly ok: boolean;
  readonly action: string;
  readonly tenantId?: string | undefined;
  readonly revisions?: readonly unknown[] | undefined;
  readonly revision?: unknown | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: string | undefined;
}

export interface DevOptions {
  config?: string | undefined;
  spec?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  baseUrl?: string | undefined;
  cwd?: string | undefined;
  tools?: readonly ToolDefinition[] | undefined;
  tenantId?: string | undefined;
  stdin?: Readable | undefined;
  stdout?: Writable | undefined;
  signal?: AbortSignal | undefined;
}

export interface DevResult {
  ok: boolean;
  serverName: string;
  toolCount: number;
  toolNames: readonly string[];
  close(): Promise<void>;
  closed: Promise<void>;
  error?: string | undefined;
}

export interface ExportOptions {
  config?: string | undefined;
  spec?: string | undefined;
  /** With --from-gateway: eject a persisted bundle revision. */
  bundle?: string | undefined;
  /** With --from-gateway --bundle: bundle revision id (defaults active). */
  revision?: string | undefined;
  allowHttp?: boolean | undefined;
  transport?: "stdio" | "http" | undefined;
  requireContract?: boolean | undefined;
  tools?: readonly ToolDefinition[] | undefined;
  output?: string | undefined;
  force?: boolean | undefined;
  check?: boolean | undefined;
  /** Override the generator version (tests and embedders only). */
  version?: string | undefined;
  workspaceDependencies?: boolean | undefined;
  /** Explicit path to a cloned ChainMcp repository for `file:` dependencies. */
  localDeps?: string | undefined;
  dependencyOverrides?: Record<string, string> | undefined;
  cwd?: string | undefined;
  /** Eject contract from dynamic gateway / SQLite storage. */
  fromGateway?: boolean | undefined;
  /** Contract name to export/eject when working with gateway configurations. */
  contract?: string | undefined;
  /** Tenant identifier for contract. */
  tenant?: string | undefined;
  /** Path to storage database file. */
  storagePath?: string | undefined;
}

export interface ExportResult {
  ok: boolean;
  outputDir: string;
  manifest: ProjectManifest;
  filesWritten: readonly string[];
  verifiedReproducible?: boolean | undefined;
  error?: string | undefined;
}

export interface EjectOptions {
  config?: string | undefined;
  contract?: string | undefined;
  /** Eject a persisted bundle revision (`bundle:<id>`) from shared storage. */
  bundle?: string | undefined;
  /** Bundle revision id to eject instead of the active revision. */
  revision?: string | undefined;
  tenant?: string | undefined;
  storagePath?: string | undefined;
  output?: string | undefined;
  force?: boolean | undefined;
  check?: boolean | undefined;
  version?: string | undefined;
  workspaceDependencies?: boolean | undefined;
  localDeps?: string | undefined;
  dependencyOverrides?: Record<string, string> | undefined;
  transport?: "stdio" | "http" | undefined;
  cwd?: string | undefined;
}

export interface EjectResult {
  ok: boolean;
  contractName: string;
  outputDir: string;
  manifest: ProjectManifest;
  filesWritten: readonly string[];
  verifiedReproducible?: boolean | undefined;
  error?: string | undefined;
}

export interface AgentServerOptions {
  config?: string | undefined;
  transport?: "stdio" | "http" | undefined;
  port?: number | undefined;
  host?: string | undefined;
  tenant?: string | undefined;
  token?: string | undefined;
  cwd?: string | undefined;
  stdin?: Readable | undefined;
  stdout?: Writable | undefined;
  signal?: AbortSignal | undefined;
  requireApproval?: boolean | undefined;
}

export interface AgentServerResult {
  ok: boolean;
  serverName: string;
  toolCount: number;
  url?: URL | undefined;
  close: () => Promise<void>;
  closed: Promise<void>;
  error?: string | undefined;
}

export interface DiagnosticsCommandOptions {
  readonly config?: string | undefined;
  readonly tenant?: string | undefined;
  readonly contract?: string | undefined;
  readonly tool?: string | undefined;
  readonly window?: number | string | undefined;
  readonly json?: boolean | undefined;
  readonly tokenBloatThreshold?: number | undefined;
  readonly cwd?: string | undefined;
  readonly io?: CliIo | undefined;
}

export interface DiagnosticsCommandResult {
  readonly ok: boolean;
  readonly report?: DiagnosticReport | undefined;
  readonly error?: string | undefined;
}

export interface ProposalsCommandOptions {
  readonly action?: "list" | "diff" | "approve" | "reject" | undefined;
  readonly revisionId?: string | undefined;
  readonly config?: string | undefined;
  readonly tenant?: string | undefined;
  readonly contract?: string | undefined;
  readonly comment?: string | undefined;
  readonly reason?: string | undefined;
  readonly json?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly io?: CliIo | undefined;
}

export interface ProposalsCommandResult {
  readonly ok: boolean;
  readonly action: string;
  readonly proposals?: unknown[] | undefined;
  readonly proposal?: unknown | undefined;
  readonly diff?: unknown | undefined;
  readonly result?: unknown | undefined;
  readonly error?: string | undefined;
}

export interface CliIo {
  stdout?: ((msg: string) => void) | undefined;
  stderr?: ((msg: string) => void) | undefined;
  stdin?: Readable | undefined;
  stdoutStream?: Writable | undefined;
}
