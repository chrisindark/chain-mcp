import {
  generateClientExportSnippets,
  type DeclarativeAdminBundleExportInput,
} from "@chainmcp/admin";
import { COMPILER_VERSION, compileOpenApi } from "@chainmcp/compiler";
import {
  declarativeToolPolicy,
  parseDeclarativeToolDescriptor,
  type DeclarativeHttpMethod,
  type DeclarativeToolDescriptor,
} from "@chainmcp/declarative";

import {
  attachCompiledToolsArtifact,
  buildDeclarativeManifest,
  hashContent,
  serializeCompiledTools,
} from "./manifest.js";
import {
  renderBundleReadme,
  renderConfigYaml,
  renderDockerfile,
  renderDockerignore,
  renderGitignore,
  renderPackageJson,
  renderServerTs,
  renderToolsTs,
  renderTsconfigBuildJson,
  renderTsconfigJson,
} from "./templates.js";
import type { ProjectManifest } from "./types.js";
import { getCliVersion } from "./version.js";
import { createZipArchive, type ZipEntry } from "./zip.js";

export interface BundleZipArchiveOptions {
  /** Override the generator/dependency version instead of reading CLI package.json. */
  readonly version?: string | undefined;
}

export interface BundleZipArchiveResult {
  readonly fileName: string;
  readonly contentType: "application/zip";
  readonly bytes: Uint8Array;
  readonly files: readonly string[];
  readonly manifest: ProjectManifest;
}

function sanitizeName(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 48) : "bundle";
}

function visibleBundleToolName(
  tool: DeclarativeAdminBundleExportInput["definition"]["tools"][number],
): string {
  const base = tool.name ?? tool.tool;
  return tool.prefix !== undefined ? `${tool.prefix}__${base}` : base;
}

function descriptorsFromCompiled(
  compiled: ReturnType<typeof compileOpenApi>,
): DeclarativeToolDescriptor[] {
  if (!compiled.ok) return [];
  return compiled.tools.map((operation) => ({
    descriptorVersion: 1,
    name: operation.name,
    description: operation.description,
    enabled: true,
    inputSchema: operation.inputSchema,
    request: {
      method: operation.method.toUpperCase() as DeclarativeHttpMethod,
      path: operation.path,
      parameters: operation.parameters.map((parameter) => ({
        name: parameter.name,
        in: parameter.in,
        required: parameter.required,
      })),
      ...(operation.requestBody
        ? {
            body: {
              mediaType: operation.requestBody.mediaType,
              required: operation.requestBody.required,
            },
          }
        : {}),
    },
    ...(operation.operation.requiredScopes &&
    operation.operation.requiredScopes.length > 0
      ? {
          policy: {
            requiredScopes: operation.operation.requiredScopes,
          },
        }
      : {}),
  }));
}

export async function createBundleZipArchive(
  input: DeclarativeAdminBundleExportInput,
  options?: BundleZipArchiveOptions,
): Promise<BundleZipArchiveResult> {
  const version =
    options?.version !== undefined && options.version.trim().length > 0
      ? options.version.trim()
      : await getCliVersion();
  const descriptorSources = new Map<string, DeclarativeToolDescriptor[]>();
  for (const source of input.sources) {
    const key = `${source.contractName}\u0000${source.revisionId}`;
    const compiled = compileOpenApi(source.specContent, {
      strict: source.strict,
    });
    if (!compiled.ok) {
      const details = compiled.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) => `[${diagnostic.code}] ${diagnostic.message}`)
        .join("; ");
      throw new Error(
        `Source '${source.contractName}' revision '${source.revisionId}' failed compilation: ${details}`,
      );
    }
    descriptorSources.set(key, descriptorsFromCompiled(compiled));
  }

  const curated: DeclarativeToolDescriptor[] = [];
  for (const entry of input.definition.tools) {
    const sourceDescriptors = descriptorSources.get(
      `${entry.contract}\u0000${entry.revisionId}`,
    );
    if (sourceDescriptors === undefined) {
      throw new Error(
        `Bundle source '${entry.contract}' revision '${entry.revisionId}' is missing from the export source set`,
      );
    }
    const source = sourceDescriptors.find(
      (descriptor) => descriptor.name === entry.tool,
    );
    if (source === undefined) {
      throw new Error(
        `Bundle tool '${entry.contract}.${entry.tool}' was not found in revision '${entry.revisionId}'`,
      );
    }
    const policy = { ...(source.policy ?? {}) };
    if (entry.projection !== undefined) {
      policy.outputFields = entry.projection;
    }
    if (entry.cache !== undefined) {
      policy.cacheTtlSeconds = entry.cache.ttlSeconds;
    }
    curated.push({
      ...source,
      name: visibleBundleToolName(entry),
      description: entry.description ?? source.description,
      enabled: true,
      ...(Object.keys(policy).length > 0 ? { policy } : {}),
    });
  }
  if (curated.length === 0) {
    throw new Error("Bundle has no tools to export");
  }

  const compiledOperations: unknown[] = [];
  for (const descriptor of curated) {
    const parsed = parseDeclarativeToolDescriptor(descriptor);
    const policy = declarativeToolPolicy(descriptor);
    compiledOperations.push({
      ...parsed.operation,
      ...(policy.cache !== undefined ? { cache: policy.cache } : {}),
      ...(policy.output !== undefined ? { output: policy.output } : {}),
      ...(policy.timeoutMs !== undefined
        ? { timeoutMs: policy.timeoutMs }
        : {}),
    });
  }

  const projectName = `chainmcp-${sanitizeName(input.tenantId)}-${sanitizeName(input.bundleId)}-server`;
  const descriptorsContent = `${JSON.stringify(curated, null, 2)}\n`;
  const archiveRevision = hashContent(descriptorsContent);
  const serialized = serializeCompiledTools(compiledOperations, {
    contractRevision: archiveRevision,
  });
  const manifest = attachCompiledToolsArtifact(
    buildDeclarativeManifest(projectName, compiledOperations, {
      generatorVersion: version,
      contractRevision: archiveRevision,
      sourceHash: hashContent(descriptorsContent),
    }),
    serialized.artifact,
  );

  const transport = input.transport;
  const allowInsecureHttp = input.destinationPolicy.allowInsecureHttp === true;
  const configYaml = renderConfigYaml({
    name: projectName,
    allowedHosts: input.destinationPolicy.allowedHosts,
    baseUrl: input.destinationPolicy.baseUrl,
    specRelativePath: "./descriptors.json",
    allowInsecureHttp,
    transport,
    ...(transport === "http" ? { host: "0.0.0.0", port: 3333 } : {}),
    ...(transport === "http"
      ? {
          inboundAuth: {
            tenantId: input.tenantId,
            principalId: "self-hosted-client",
            scopes: input.requiredScopes,
            tokenEnvVar: "CHAINMCP_TOKEN",
          },
        }
      : {}),
  });

  const snippetResult = await generateClientExportSnippets({
    serverName: `bundle-${input.bundleId}`,
    transport,
    configPath: "./chainmcp.config.yaml",
    ...(transport === "http"
      ? { remoteUrl: "https://<your-domain>/mcp", tokenEnv: true }
      : {}),
  });

  const materializedSources = input.sources.map((source) => ({
    fileName: `${sanitizeName(source.contractName)}--${sanitizeName(source.revisionId).slice(0, 12)}.openapi.yaml`,
    contractName: source.contractName,
    revisionId: source.revisionId,
    content: source.specContent,
  }));

  const readme = renderBundleReadme({
    name: projectName,
    bundleId: input.bundleId,
    tenantId: input.tenantId,
    bundleRevisionId: input.bundleRevisionId,
    archiveRevision,
    toolCount: curated.length,
    transport,
    sources: materializedSources.map((source) => ({
      fileName: source.fileName,
      contractName: source.contractName,
      revisionId: source.revisionId,
    })),
    cursorSnippet: JSON.stringify(snippetResult.snippets.cursor.json, null, 2),
    claudeDesktopSnippet: JSON.stringify(
      snippetResult.snippets.claudeDesktop.json,
      null,
      2,
    ),
    claudeCodeSnippet: snippetResult.snippets.claudeCode.snippet,
  });

  const envExample = `# Generated by ChainMcp for bundle ${input.bundleId} (tenant ${input.tenantId})
# Required for HTTP transport: inbound bearer token. Use a long random value.
CHAINMCP_TOKEN=replace-with-a-long-random-token
# Add upstream credential variables referenced from auth.upstream in
# chainmcp.config.yaml (for example UPSTREAM_API_TOKEN=...). Never commit real secrets.
`;

  const files = new Map<string, string | Uint8Array>();
  files.set("package.json", renderPackageJson({ name: projectName, version }));
  files.set("tsconfig.json", renderTsconfigJson());
  files.set("tsconfig.build.json", renderTsconfigBuildJson());
  files.set("descriptors.json", descriptorsContent);
  files.set("chainmcp.manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  files.set("compiled-tools.json", serialized.content);
  files.set("dist/compiled-tools.json", serialized.content);
  files.set("chainmcp.config.yaml", configYaml);
  files.set(
    "bundle.metadata.json",
    `${JSON.stringify(
      {
        formatVersion: 1,
        tenantId: input.tenantId,
        bundleId: input.bundleId,
        bundleContractName: input.contractName,
        bundleRevisionId: input.bundleRevisionId,
        archiveRevision,
        toolCount: curated.length,
        transport,
        generatedAt: manifest.generatedAt,
      },
      null,
      2,
    )}\n`,
  );
  files.set(
    "src/server.ts",
    renderServerTs({ version, compilerVersion: COMPILER_VERSION }),
  );
  files.set("src/tools.ts", renderToolsTs({ blank: true }));
  files.set("Dockerfile", renderDockerfile());
  files.set(".dockerignore", renderDockerignore());
  files.set(".gitignore", renderGitignore());
  files.set(".env.example", envExample);
  files.set("README.md", readme);
  for (const source of materializedSources) {
    files.set(`spec/sources/${source.fileName}`, source.content);
  }

  const zipEntries: ZipEntry[] = [...files.entries()].map(
    ([path, content]) => ({
      path: `${projectName}/${path}`,
      content,
    }),
  );
  const bytes = createZipArchive(zipEntries);
  const revisionShort = sanitizeName(input.bundleRevisionId).slice(0, 12);
  const fileName = `${projectName}-${revisionShort}.zip`;
  return {
    fileName,
    contentType: "application/zip",
    bytes,
    files: [...files.keys()].sort(),
    manifest,
  };
}
