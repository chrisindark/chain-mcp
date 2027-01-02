import type {
  DeclarativeAdminBundleExportInput,
  DeclarativeAdminBundleExportSource,
} from "@chainmcp/admin";
import {
  createBundleZipArchive,
  type BundleZipArchiveResult,
} from "@chainmcp/cli";
import { normalizeHostname } from "@chainmcp/executor";

import type {
  BundleRecord,
  BundleRevisionRecord,
  ContractRecord,
  ContractRevisionRecord,
} from "./types.js";

export class BundleExportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BundleExportError";
  }
}

export interface BundleDestinationPolicy {
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
  readonly allowInsecureHttp: boolean;
}

export function intersectAllowedHosts(
  contracts: readonly ContractRecord[],
): string[] {
  if (contracts.length === 0) {
    return [];
  }
  const first = contracts[0]!;
  let common = new Set(first.allowedHosts.map((host) => host.toLowerCase()));
  for (const contract of contracts.slice(1)) {
    const hosts = new Set(
      contract.allowedHosts.map((host) => host.toLowerCase()),
    );
    common = new Set([...common].filter((host) => hosts.has(host)));
  }
  return [...common].sort();
}

/**
 * Resolves the single destination policy a generated bundle server can use.
 * Mirrors the gateway's bundle destination intersection: hosts must be shared
 * by every source contract, and the base URL must target an allowlisted host.
 */
export function resolveBundleDestination(
  contracts: readonly ContractRecord[],
): BundleDestinationPolicy | undefined {
  const allowedHosts = intersectAllowedHosts(contracts);
  if (allowedHosts.length === 0) {
    return undefined;
  }
  const allowedSet = new Set(allowedHosts);
  let baseUrl: string | undefined;
  for (const contract of contracts) {
    let parsed: URL;
    try {
      parsed = new URL(contract.baseUrl);
    } catch {
      continue;
    }
    const protocolAllowed =
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && contract.allowInsecureHttp);
    if (!protocolAllowed) continue;
    let host: string;
    try {
      host = normalizeHostname(parsed.hostname);
    } catch {
      continue;
    }
    if (allowedSet.has(host)) {
      baseUrl = contract.baseUrl;
      break;
    }
  }
  if (!baseUrl) {
    return {
      baseUrl: `https://${allowedHosts[0]}`,
      allowedHosts,
      allowInsecureHttp: false,
    };
  }
  return {
    baseUrl,
    allowedHosts,
    allowInsecureHttp:
      new URL(baseUrl).protocol === "http:" &&
      contracts.every((contract) => contract.allowInsecureHttp),
  };
}

export async function exportBundleZip(input: {
  readonly tenantSlug: string;
  readonly bundle: BundleRecord;
  readonly bundleRevision: BundleRevisionRecord;
  readonly contractsByName: ReadonlyMap<
    string,
    {
      readonly contract: ContractRecord;
      readonly revisions: readonly ContractRevisionRecord[];
    }
  >;
  readonly transport?: "http" | "stdio" | undefined;
  readonly generatorVersion?: string | undefined;
}): Promise<BundleZipArchiveResult> {
  const sourceContracts: ContractRecord[] = [];
  const sources: DeclarativeAdminBundleExportSource[] = [];
  const seenSources = new Set<string>();
  const toolNames: string[] = [];

  for (const entry of input.bundleRevision.definition.tools) {
    const found = input.contractsByName.get(entry.contract);
    if (!found) {
      throw new BundleExportError(
        "BUNDLE_SOURCE_MISSING",
        `Referenced contract '${entry.contract}' was not found`,
      );
    }
    const revision = found.revisions.find(
      (candidate) => candidate.revisionHash === entry.revisionId,
    );
    if (!revision) {
      throw new BundleExportError(
        "BUNDLE_REVISION_MISSING",
        `Referenced contract '${entry.contract}' revision '${entry.revisionId}' was not found`,
      );
    }
    const sourceKey = `${entry.contract}\u0000${revision.revisionHash}`;
    if (!seenSources.has(sourceKey)) {
      seenSources.add(sourceKey);
      sourceContracts.push(found.contract);
      sources.push({
        contractName: found.contract.name,
        revisionId: revision.revisionHash,
        specContent: revision.specContent,
        strict: revision.strict,
        destinationPolicy: {
          baseUrl: found.contract.baseUrl,
          allowedHosts: [...found.contract.allowedHosts],
          allowInsecureHttp: found.contract.allowInsecureHttp,
        },
      });
    }
    const baseName = entry.name ?? entry.tool;
    toolNames.push(entry.prefix ? `${entry.prefix}__${baseName}` : baseName);
  }

  const destination = resolveBundleDestination(sourceContracts);
  if (!destination) {
    throw new BundleExportError(
      "BUNDLE_DESTINATION_INVALID",
      "Bundle source contracts share no common allowedHosts; cannot export safely",
    );
  }
  const exportInput: DeclarativeAdminBundleExportInput = {
    tenantId: input.tenantSlug,
    bundleId: input.bundle.slug,
    bundleRevisionId: input.bundleRevision.revisionHash,
    contractName: `bundle:${input.bundle.slug}`,
    definition: input.bundleRevision.definition,
    destinationPolicy: {
      baseUrl: destination.baseUrl,
      allowedHosts: [...destination.allowedHosts],
      allowInsecureHttp: destination.allowInsecureHttp,
    },
    requiredScopes: input.bundleRevision.requiredScopes,
    toolNames,
    sources,
    transport: input.transport ?? input.bundle.transport,
  };

  return await createBundleZipArchive(
    exportInput,
    input.generatorVersion !== undefined
      ? { version: input.generatorVersion }
      : undefined,
  );
}
