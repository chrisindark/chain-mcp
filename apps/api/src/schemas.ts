import { normalizeAllowedHost, normalizeHostname } from "@chainmcp/executor";
import { z } from "zod";

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const CONTRACT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const MUTATION_METHODS = new Set(["post", "put", "patch", "delete"]);

export const CreateTenantBodySchema = z.object({
  slug: z
    .string()
    .regex(SLUG_PATTERN, "Slug must be lowercase alphanumeric/hyphens"),
  name: z.string().trim().min(1).max(120),
});

export const MemberParamsSchema = z.object({
  tenantSlug: z.string().min(1),
  memberId: z.coerce.number().int().positive(),
});

export const InviteParamsSchema = z.object({
  tenantSlug: z.string().min(1),
  inviteId: z.coerce.number().int().positive(),
});

export const UpdateMemberRoleBodySchema = z.object({
  role: z.enum(["owner", "admin", "member"]),
});

export const CreateInviteBodySchema = z.object({
  email: z.string().trim().email().max(320),
  role: z.enum(["admin", "member"]).default("member"),
});

export const AcceptInviteBodySchema = z.object({
  token: z.string().trim().min(16).max(256),
});

export const CreateContractBodySchema = z.object({
  name: z
    .string()
    .regex(
      CONTRACT_NAME_PATTERN,
      "Contract name must be 1-64 alphanumeric, hyphen, or underscore characters",
    ),
  description: z.string().trim().max(500).optional(),
  baseUrl: z.string().url(),
  allowedHosts: z.array(z.string().trim().min(1)).min(1).max(32),
  allowInsecureHttp: z.boolean().optional(),
  specContent: z.string().min(1).max(1_500_000),
  sourceKind: z.enum(["upload", "paste", "url"]).default("paste"),
  strict: z.boolean().default(true),
});

export const BundleToolSchema = z.object({
  contract: z.string().regex(CONTRACT_NAME_PATTERN),
  tool: z.string().trim().min(1).max(128),
  revisionId: z.string().trim().min(1).max(128).optional(),
  prefix: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,32}$/)
    .optional(),
  name: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  description: z.string().trim().max(1_000).optional(),
  projection: z
    .object({
      include: z.array(z.string().min(1)).optional(),
      exclude: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  cache: z
    .object({
      ttlSeconds: z.number().int().min(1).max(86_400),
    })
    .optional(),
});

export const TenantParamsSchema = z.object({
  tenantSlug: z.string().min(1),
});

export const ContractParamsSchema = z.object({
  tenantSlug: z.string().min(1),
  contractName: z.string().min(1),
});

export const ContractRevisionParamsSchema = z.object({
  tenantSlug: z.string().min(1),
  contractName: z.string().min(1),
  revisionHash: z.string().min(1).max(128),
});

export const UpdateContractBodySchema = z.object({
  name: z
    .string()
    .regex(
      CONTRACT_NAME_PATTERN,
      "Contract name must be 1-64 alphanumeric, hyphen, or underscore characters",
    )
    .optional(),
  description: z.string().trim().max(500).nullable().optional(),
  baseUrl: z.string().url().optional(),
  allowedHosts: z.array(z.string().trim().min(1)).min(1).max(32).optional(),
  allowInsecureHttp: z.boolean().optional(),
});

export const BundleParamsSchema = z.object({
  tenantSlug: z.string().min(1),
  bundleSlug: z.string().min(1),
});

export const ExportBundleQuerySchema = z.object({
  revision: z.string().optional(),
  transport: z.enum(["http", "stdio"]).optional(),
});

export const CreateBundleBodySchema = z.object({
  slug: z
    .string()
    .regex(SLUG_PATTERN, "Bundle slug must be lowercase alphanumeric/hyphens"),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  maxTools: z.number().int().min(1).max(200).default(40),
  transport: z.enum(["http", "stdio"]).default("http"),
  tools: z.array(BundleToolSchema).min(1).max(200),
});

export const UpdateBundleBodySchema = z.object({
  slug: z
    .string()
    .regex(SLUG_PATTERN, "Bundle slug must be lowercase alphanumeric/hyphens")
    .optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  maxTools: z.number().int().min(1).max(200).optional(),
  transport: z.enum(["http", "stdio"]).optional(),
  tools: z.array(BundleToolSchema).min(1).max(200).optional(),
});

export function validateDestination(input: {
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
  readonly allowInsecureHttp: boolean;
}):
  | { ok: true; baseUrl: string; allowedHosts: string[] }
  | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(input.baseUrl);
  } catch {
    return { ok: false, error: "baseUrl must be a valid URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "baseUrl must use http or https" };
  }
  if (parsed.protocol === "http:" && !input.allowInsecureHttp) {
    return {
      ok: false,
      error: "http baseUrl requires allowInsecureHttp: true",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "baseUrl must not embed credentials",
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      error: "baseUrl must not contain query parameters or fragments",
    };
  }

  const normalizedHosts = new Set<string>();
  for (const rawHost of input.allowedHosts) {
    try {
      normalizedHosts.add(normalizeAllowedHost(rawHost.trim()));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: `Invalid allowedHosts entry '${rawHost}': ${reason}`,
      };
    }
  }

  let baseHost: string;
  try {
    baseHost = normalizeHostname(parsed.hostname);
  } catch {
    return { ok: false, error: "baseUrl host is invalid" };
  }
  if (!normalizedHosts.has(baseHost)) {
    return {
      ok: false,
      error: `baseUrl host '${baseHost}' must be included in allowedHosts`,
    };
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  return {
    ok: true,
    baseUrl: `${parsed.origin}${pathname}`,
    allowedHosts: [...normalizedHosts].sort(),
  };
}
