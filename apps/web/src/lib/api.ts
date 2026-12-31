import { publicEnv } from "./env";

export const CORRELATION_ID_HEADER = "X-Correlation-ID";
export const REQUEST_ID_HEADER = "X-Request-ID";
const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function createCorrelationId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly correlationId: string | undefined;

  constructor(message: string, status: number, correlationId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.correlationId = correlationId;
  }
}

export function formatApiError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ApiError && error.correlationId) {
    return `${message} (ref: ${error.correlationId})`;
  }
  return message;
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  if (!headers) return {};
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const normalized: Record<string, string> = {};
    headers.forEach((value, key) => {
      normalized[key] = value;
    });
    return normalized;
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...(headers as Record<string, string>) };
}

function getHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

function withCorrelationHeaders(headersInit?: HeadersInit): {
  headers: Record<string, string>;
  correlationId: string;
} {
  const headers = normalizeHeaders(headersInit);
  const incomingCorrelation = getHeaderCaseInsensitive(
    headers,
    CORRELATION_ID_HEADER,
  );
  const incomingRequest = getHeaderCaseInsensitive(headers, REQUEST_ID_HEADER);
  const validCorrelation =
    incomingCorrelation && SAFE_CORRELATION_ID_RE.test(incomingCorrelation)
      ? incomingCorrelation
      : undefined;
  const validRequest =
    incomingRequest && SAFE_CORRELATION_ID_RE.test(incomingRequest)
      ? incomingRequest
      : undefined;
  const correlationId =
    validCorrelation ?? validRequest ?? createCorrelationId();
  const requestId = validRequest ?? correlationId;

  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower === "x-correlation-id" || lower === "x-request-id") {
      delete headers[key];
    }
  }
  headers[CORRELATION_ID_HEADER] = correlationId;
  headers[REQUEST_ID_HEADER] = requestId;
  return { headers, correlationId };
}

export interface TenantSummary {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly role: "owner" | "admin" | "member";
  readonly createdAt: string;
}

export interface TenantMemberSummary {
  readonly id: number;
  readonly tenantId: number;
  readonly userId: string;
  readonly email?: string;
  readonly role: "owner" | "admin" | "member";
  readonly createdAt: string;
}

export interface TenantInviteSummary {
  readonly id: number;
  readonly tenantId: number;
  readonly email: string;
  readonly role: "admin" | "member";
  readonly invitedBy: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface CompiledToolSummary {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly description: string;
  readonly requiredScopes: readonly string[];
}

export interface ContractRevisionSummary {
  readonly id: number;
  readonly revisionHash: string;
  readonly sourceKind: "upload" | "paste" | "url";
  readonly strict: boolean;
  readonly toolCount: number;
  readonly toolsSummary: readonly CompiledToolSummary[];
  readonly createdAt: string;
}

export interface ContractSummary {
  readonly id: number;
  readonly name: string;
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
  readonly allowInsecureHttp: boolean;
  readonly latestRevision?: ContractRevisionSummary;
}

export interface BundleSummary {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly maxTools: number;
  readonly transport: "http" | "stdio";
  readonly latestRevision?: {
    readonly revisionHash: string;
    readonly toolCount: number;
    readonly requiredScopes: readonly string[];
    readonly createdAt: string;
    readonly definition?: {
      readonly maxTools: number;
      readonly tools: ReadonlyArray<{
        readonly contract: string;
        readonly tool: string;
        readonly revisionId: string;
      }>;
    };
  };
}

export interface BundleDetailResponse {
  readonly bundle: BundleSummary;
  readonly revisions: ReadonlyArray<{
    readonly revisionHash: string;
    readonly toolCount: number;
    readonly requiredScopes: readonly string[];
    readonly createdAt: string;
    readonly definition: {
      readonly maxTools: number;
      readonly tools: ReadonlyArray<{
        readonly contract: string;
        readonly tool: string;
        readonly revisionId: string;
      }>;
    };
  }>;
}

export interface ContractDetailResponse {
  readonly contract: ContractSummary;
  readonly revisions: ContractRevisionSummary[];
}

function apiBaseUrl(): string {
  const proxy =
    process.env.NEXT_PUBLIC_API_PROXY ?? publicEnv.NEXT_PUBLIC_API_PROXY;
  if (proxy !== "false") {
    return "";
  }
  return (
    process.env.NEXT_PUBLIC_API_URL ||
    publicEnv.NEXT_PUBLIC_API_URL ||
    "http://127.0.0.1:4000"
  )
    .trim()
    .replace(/\/+$/, "");
}

async function apiFetchResponse(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<{ response: Response; correlationId: string | undefined }> {
  const correlation = withCorrelationHeaders(init?.headers);
  const method = (init?.method ?? "GET").toUpperCase();
  const maxAttempts = method === "GET" || method === "HEAD" ? 2 : 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${apiBaseUrl()}${path}`, {
        ...init,
        signal: init?.signal ?? controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...correlation.headers,
        },
      });
      if (
        attempt < maxAttempts &&
        (response.status === 502 ||
          response.status === 503 ||
          response.status === 504)
      ) {
        continue;
      }
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        const correlationId =
          response.headers.get(CORRELATION_ID_HEADER) ??
          correlation.correlationId;
        throw new ApiError(
          payload?.error?.message ?? `Request failed (${response.status})`,
          response.status,
          correlationId,
        );
      }
      return {
        response,
        correlationId:
          response.headers.get(CORRELATION_ID_HEADER) ??
          correlation.correlationId,
      };
    } catch (error) {
      lastError = error;
      if (error instanceof ApiError || attempt >= maxAttempts) {
        throw error;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function apiFetch<T>(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<T> {
  const { response } = await apiFetchResponse(path, accessToken, init);
  return (await response.json()) as T;
}

export async function listTenants(
  accessToken: string,
): Promise<TenantSummary[]> {
  const data = await apiFetch<{ tenants: TenantSummary[] }>(
    "/api/v1/tenants",
    accessToken,
  );
  return data.tenants;
}

export async function createTenant(
  accessToken: string,
  input: { slug: string; name: string },
): Promise<TenantSummary> {
  const data = await apiFetch<{ tenant: TenantSummary }>(
    "/api/v1/tenants",
    accessToken,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.tenant;
}

export async function listTenantMembers(
  accessToken: string,
  tenantSlug: string,
): Promise<{
  members: TenantMemberSummary[];
  invites: TenantInviteSummary[];
}> {
  return await apiFetch<{
    members: TenantMemberSummary[];
    invites: TenantInviteSummary[];
  }>(`/api/v1/tenants/${encodeURIComponent(tenantSlug)}/members`, accessToken);
}

export async function updateTenantMemberRole(
  accessToken: string,
  tenantSlug: string,
  memberId: number,
  role: "owner" | "admin" | "member",
): Promise<TenantMemberSummary> {
  const data = await apiFetch<{ member: TenantMemberSummary }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/members/${memberId}`,
    accessToken,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
  );
  return data.member;
}

export async function removeTenantMember(
  accessToken: string,
  tenantSlug: string,
  memberId: number,
): Promise<void> {
  await apiFetch<{ removed: boolean }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/members/${memberId}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function createTenantInvite(
  accessToken: string,
  tenantSlug: string,
  input: { email: string; role: "admin" | "member" },
): Promise<{ invite: TenantInviteSummary; token: string }> {
  return await apiFetch<{ invite: TenantInviteSummary; token: string }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/invites`,
    accessToken,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function revokeTenantInvite(
  accessToken: string,
  tenantSlug: string,
  inviteId: number,
): Promise<void> {
  await apiFetch<{ revoked: boolean }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/invites/${inviteId}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function acceptTenantInvite(
  accessToken: string,
  token: string,
): Promise<{ tenant: TenantSummary; member: TenantMemberSummary }> {
  return await apiFetch<{ tenant: TenantSummary; member: TenantMemberSummary }>(
    "/api/v1/invites/accept",
    accessToken,
    {
      method: "POST",
      body: JSON.stringify({ token }),
    },
  );
}

export async function listContracts(
  accessToken: string,
  tenantSlug: string,
): Promise<ContractSummary[]> {
  const data = await apiFetch<{ contracts: ContractSummary[] }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts`,
    accessToken,
  );
  return data.contracts;
}

export async function createContract(
  accessToken: string,
  tenantSlug: string,
  input: {
    name: string;
    baseUrl: string;
    allowedHosts: string[];
    specContent: string;
    sourceKind: "upload" | "paste";
    strict: boolean;
  },
): Promise<ContractSummary> {
  const data = await apiFetch<{ contract: ContractSummary }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts`,
    accessToken,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.contract;
}

export async function getContract(
  accessToken: string,
  tenantSlug: string,
  contractName: string,
): Promise<ContractDetailResponse> {
  return await apiFetch<ContractDetailResponse>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts/${encodeURIComponent(contractName)}`,
    accessToken,
  );
}

export async function updateContract(
  accessToken: string,
  tenantSlug: string,
  contractName: string,
  input: {
    name?: string;
    description?: string | null;
    baseUrl?: string;
    allowedHosts?: string[];
    allowInsecureHttp?: boolean;
  },
): Promise<ContractSummary> {
  const data = await apiFetch<{ contract: ContractSummary }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts/${encodeURIComponent(contractName)}`,
    accessToken,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.contract;
}

export async function deleteContract(
  accessToken: string,
  tenantSlug: string,
  contractName: string,
): Promise<void> {
  await apiFetch<{ deleted: boolean }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts/${encodeURIComponent(contractName)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function deleteContractRevision(
  accessToken: string,
  tenantSlug: string,
  contractName: string,
  revisionHash: string,
): Promise<void> {
  await apiFetch<{ deleted: boolean }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/contracts/${encodeURIComponent(contractName)}/revisions/${encodeURIComponent(revisionHash)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function listBundles(
  accessToken: string,
  tenantSlug: string,
): Promise<BundleSummary[]> {
  const data = await apiFetch<{ bundles: BundleSummary[] }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles`,
    accessToken,
  );
  return data.bundles;
}

export async function getBundle(
  accessToken: string,
  tenantSlug: string,
  bundleSlug: string,
): Promise<BundleDetailResponse> {
  return await apiFetch<BundleDetailResponse>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles/${encodeURIComponent(bundleSlug)}`,
    accessToken,
  );
}

export async function createBundle(
  accessToken: string,
  tenantSlug: string,
  input: {
    slug: string;
    name: string;
    maxTools: number;
    transport: "http" | "stdio";
    tools: Array<{ contract: string; tool: string; revisionId?: string }>;
  },
): Promise<{ bundle: BundleSummary }> {
  return await apiFetch<{ bundle: BundleSummary }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles`,
    accessToken,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function updateBundle(
  accessToken: string,
  tenantSlug: string,
  bundleSlug: string,
  input: {
    slug?: string;
    name?: string;
    description?: string | null;
    maxTools?: number;
    transport?: "http" | "stdio";
    tools?: Array<{ contract: string; tool: string; revisionId?: string }>;
  },
): Promise<{ bundle: BundleSummary }> {
  return await apiFetch<{ bundle: BundleSummary }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles/${encodeURIComponent(bundleSlug)}`,
    accessToken,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

export async function deleteBundle(
  accessToken: string,
  tenantSlug: string,
  bundleSlug: string,
): Promise<void> {
  await apiFetch<{ deleted: boolean }>(
    `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles/${encodeURIComponent(bundleSlug)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function downloadBundleZip(
  accessToken: string,
  tenantSlug: string,
  bundleSlug: string,
  transport: "http" | "stdio",
): Promise<void> {
  const path = `/api/v1/tenants/${encodeURIComponent(tenantSlug)}/bundles/${encodeURIComponent(bundleSlug)}/export?transport=${transport}`;
  const { response } = await apiFetchResponse(path, accessToken);
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/);
  const fileName = match?.[1] ?? `${bundleSlug}-${transport}.zip`;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
