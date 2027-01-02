/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  timingSafeEqual,
  createHmac,
  createVerify,
  createPublicKey,
} from "node:crypto";
import type { ToolContext } from "@chainmcp/core";
import type { AuthInfo } from "@modelcontextprotocol/server";

export interface InboundAuthResult {
  context: ToolContext;
  authInfo?: AuthInfo | undefined;
}

/**
 * A credential that verified but cannot establish tenant context. Returned
 * instead of `undefined` so the transport answers `TENANT_REQUIRED` rather than
 * a generic unauthenticated response.
 */
export interface InboundAuthFailure {
  readonly failure: true;
  readonly code: "TENANT_REQUIRED";
  readonly message: string;
}

export type InboundAuthOutcome = InboundAuthResult | InboundAuthFailure;

/** Narrows a verifier outcome to a credential-level failure. */
export function isInboundAuthFailure(
  outcome: InboundAuthOutcome | undefined,
): outcome is InboundAuthFailure {
  return (
    outcome !== undefined && (outcome as { failure?: unknown }).failure === true
  );
}

export interface InboundAuthRequest {
  headers: Record<string, string | string[] | undefined>;
  url?: URL | undefined;
  method?: string | undefined;
}

export interface InboundAuthVerifier {
  readonly headerNames?: readonly string[] | undefined;
  verify(
    request: InboundAuthRequest,
  ): Promise<InboundAuthOutcome | undefined> | InboundAuthOutcome | undefined;
}

export interface InboundPrincipalConfig {
  tenantId: string;
  principalId: string;
  scopes?: string[] | undefined;
  email?: string | undefined;
}

export interface BearerTokenVerifierOptions {
  tokens?: Record<string, InboundPrincipalConfig> | undefined;
  verifyToken?: (
    token: string,
  ) =>
    | Promise<InboundPrincipalConfig | undefined>
    | InboundPrincipalConfig
    | undefined;
}

/**
 * Validates that a candidate principal has the required non-empty tenant and principal
 * identifiers, and optional string array scopes. Returns undefined if validation fails.
 */
function validatePrincipal(
  principal: unknown,
): InboundPrincipalConfig | undefined {
  if (!principal || typeof principal !== "object" || Array.isArray(principal)) {
    return undefined;
  }
  const candidate = principal as Record<string, unknown>;
  if (
    typeof candidate.tenantId !== "string" ||
    candidate.tenantId.trim().length === 0
  ) {
    return undefined;
  }
  if (
    typeof candidate.principalId !== "string" ||
    candidate.principalId.trim().length === 0
  ) {
    return undefined;
  }
  let scopes: string[] | undefined;
  if (candidate.scopes !== undefined) {
    if (!Array.isArray(candidate.scopes)) {
      return undefined;
    }
    for (const scope of candidate.scopes) {
      if (typeof scope !== "string") {
        return undefined;
      }
    }
    scopes = candidate.scopes as string[];
  }
  let email: string | undefined;
  if (candidate.email !== undefined) {
    if (typeof candidate.email !== "string") {
      return undefined;
    }
    const normalized = candidate.email.trim().toLowerCase();
    if (normalized.length === 0 || normalized.length > 320) {
      return undefined;
    }
    email = normalized;
  }
  return {
    tenantId: candidate.tenantId,
    principalId: candidate.principalId,
    scopes,
    ...(email !== undefined ? { email } : {}),
  };
}

/**
 * Creates an inbound verifier that parses `Authorization: Bearer <token>`
 * and maps the token to a ToolContext and AuthInfo.
 */
export function createBearerTokenVerifier(
  options: BearerTokenVerifierOptions,
): InboundAuthVerifier {
  return {
    headerNames: ["Authorization"],
    async verify(request) {
      const authHeader = getHeader(request.headers, "authorization");
      if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
        return undefined;
      }
      const token = authHeader.slice(7).trim();
      if (!token) return undefined;

      let matchedRaw: unknown;
      if (options.tokens && Object.hasOwn(options.tokens, token)) {
        matchedRaw = options.tokens[token];
      } else if (options.verifyToken) {
        matchedRaw = await options.verifyToken(token);
      }

      const matched = validatePrincipal(matchedRaw);
      if (!matched) return undefined;

      const scopes = matched.scopes ?? [];
      const context: ToolContext = {
        requestId: `inbound-${Date.now()}`,
        tenantId: matched.tenantId,
        principal: {
          id: matched.principalId,
          scopes,
          ...(matched.email !== undefined
            ? { attributes: { email: matched.email } }
            : {}),
        },
      };

      const authInfo: AuthInfo = {
        token,
        clientId: matched.principalId,
        scopes,
        extra: {
          tenantId: matched.tenantId,
          principalId: matched.principalId,
        },
      };

      return { context, authInfo };
    },
  };
}

export interface ApiKeyVerifierOptions {
  headerName?: string | undefined; // defaults to 'x-api-key'
  keys?: Record<string, InboundPrincipalConfig> | undefined;
  verifyKey?: (
    key: string,
  ) =>
    | Promise<InboundPrincipalConfig | undefined>
    | InboundPrincipalConfig
    | undefined;
}

/**
 * Creates an inbound verifier that inspects an API key header (e.g. `X-API-Key`)
 * and maps the key to a ToolContext and AuthInfo.
 */
export function createApiKeyVerifier(
  options: ApiKeyVerifierOptions,
): InboundAuthVerifier {
  const customHeader = options.headerName ?? "X-API-Key";
  const headerName = customHeader.toLowerCase();

  return {
    headerNames: [customHeader],
    async verify(request) {
      const apiKey = getHeader(request.headers, headerName);
      if (typeof apiKey !== "string") {
        return undefined;
      }
      const key = apiKey.trim();
      if (!key) {
        return undefined;
      }

      let matchedRaw: unknown;
      if (options.keys && Object.hasOwn(options.keys, key)) {
        matchedRaw = options.keys[key];
      } else if (options.verifyKey) {
        matchedRaw = await options.verifyKey(key);
      }

      const matched = validatePrincipal(matchedRaw);
      if (!matched) return undefined;

      const scopes = matched.scopes ?? [];
      const context: ToolContext = {
        requestId: `inbound-${Date.now()}`,
        tenantId: matched.tenantId,
        principal: {
          id: matched.principalId,
          scopes,
          ...(matched.email !== undefined
            ? { attributes: { email: matched.email } }
            : {}),
        },
      };

      const authInfo: AuthInfo = {
        token: key,
        clientId: matched.principalId,
        scopes,
        extra: {
          tenantId: matched.tenantId,
          principalId: matched.principalId,
        },
      };

      return { context, authInfo };
    },
  };
}

export interface JwtVerifierOptions {
  secret?: string | Buffer | undefined;
  publicKey?: string | Buffer | undefined;
  /**
   * URL of a JSON Web Key Set used to verify RS256/ES256 tokens. Keys are
   * fetched and cached; an unknown `kid` triggers a single refresh so rotated
   * keys are picked up without restarting.
   */
  jwksUri?: string | undefined;
  /** Cache lifetime for a fetched JWKS, in milliseconds (default 300000). */
  jwksCacheTtlMs?: number | undefined;
  /** Test hook / custom fetcher for JWKS retrieval. */
  fetchJwks?:
    ((uri: string) => Promise<{ keys?: unknown[] } | unknown>) | undefined;
  issuer?: string | undefined;
  audience?: string | undefined;
  clockToleranceSeconds?: number | undefined;
  /**
   * Explicit claim carrying the tenant id. When set, the implicit `tenantId`
   * and `tid` claims are not consulted.
   */
  tenantClaim?: string | undefined;
  /**
   * Tenant assigned only when a verified token carries no tenant claim. Must be
   * configured explicitly by the deployment; there is no implicit default.
   */
  fallbackTenantId?: string | undefined;
  /**
   * Refuses implicit claim names. Construction fails unless a `mapClaims`
   * mapper, `tenantClaim`, or `fallbackTenantId` resolves tenant identity.
   * Multi-tenant deployments set this so tenant identity is never guessed.
   */
  requireExplicitClaimMapping?: boolean | undefined;
  mapClaims?: (
    payload: Record<string, unknown>,
  ) =>
    | Promise<InboundPrincipalConfig | undefined>
    | InboundPrincipalConfig
    | undefined;
}

/**
 * Reads a non-empty string claim. Dotted claim names (for example
 * `app_metadata.organization_id`) traverse own properties through nested
 * objects. Blank or non-string values count as absent so a token cannot
 * satisfy the tenant requirement with whitespace.
 */
function readStringClaim(
  payload: Record<string, unknown>,
  claim: string,
): string | undefined {
  const readValue = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim().length > 0 ? value : undefined;
  if (Object.hasOwn(payload, claim)) {
    return readValue(payload[claim]);
  }
  if (!claim.includes(".")) return undefined;
  let current: unknown = payload;
  for (const segment of claim.split(".")) {
    if (
      segment.length === 0 ||
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return readValue(current);
}

function assertJwtOptions(options: JwtVerifierOptions): void {
  if (
    options.tenantClaim !== undefined &&
    options.tenantClaim.trim().length === 0
  ) {
    throw new TypeError("JWT tenantClaim must be a non-empty claim name");
  }
  if (
    options.fallbackTenantId !== undefined &&
    options.fallbackTenantId.trim().length === 0
  ) {
    throw new TypeError("JWT fallbackTenantId must be a non-empty tenant id");
  }
  if (
    options.requireExplicitClaimMapping === true &&
    options.mapClaims === undefined &&
    options.tenantClaim === undefined &&
    options.fallbackTenantId === undefined
  ) {
    throw new TypeError(
      "Multi-tenant JWT verification requires an explicit tenant mapping: provide mapClaims or tenantClaim, or configure an explicit fallback tenant.",
    );
  }
}

/**
 * Creates an inbound verifier that validates signed JSON Web Tokens (HS256, RS256, ES256)
 * from `Authorization: Bearer <jwt>` without external dependencies.
 */
export function createJwtVerifier(
  options: JwtVerifierOptions,
): InboundAuthVerifier {
  assertJwtOptions(options);
  const tolerance = options.clockToleranceSeconds ?? 30;

  const ttl = options.jwksCacheTtlMs ?? 300_000;
  let cached: { keys: any[]; fetchedAt: number } | undefined;

  async function fetchJwks(force: boolean): Promise<any[]> {
    if (!options.jwksUri) return [];
    if (!force && cached && Date.now() - cached.fetchedAt < ttl) {
      return cached.keys;
    }
    try {
      const fetcher =
        options.fetchJwks ??
        (async (uri: string) => {
          const res = await fetch(uri);
          if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
          return res.json();
        });
      const data: any = await fetcher(options.jwksUri);
      const keys = Array.isArray(data?.keys) ? data.keys : [];
      cached = { keys, fetchedAt: Date.now() };
      return keys;
    } catch {
      return cached?.keys ?? [];
    }
  }

  function jwkToPublicKey(jwk: any): any {
    try {
      return createPublicKey({ key: jwk, format: "jwk" });
    } catch {
      return undefined;
    }
  }

  return {
    headerNames: ["Authorization"],
    async verify(request) {
      const authHeader = getHeader(request.headers, "authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return undefined;
      }
      const token = authHeader.slice(7).trim();
      if (!token) return undefined;

      const parts = token.split(".");
      if (parts.length !== 3) return undefined;

      let header: Record<string, unknown>;
      let payload: Record<string, unknown>;
      try {
        header = JSON.parse(
          Buffer.from(parts[0]!, "base64url").toString("utf8"),
        );
        payload = JSON.parse(
          Buffer.from(parts[1]!, "base64url").toString("utf8"),
        );
      } catch {
        return undefined;
      }

      if (typeof header !== "object" || typeof payload !== "object") {
        return undefined;
      }

      const alg = header.alg;
      const signatureInput = `${parts[0]}.${parts[1]}`;

      if (alg === "HS256") {
        if (!options.secret) return undefined;
        const expectedSig = createHmac("sha256", options.secret)
          .update(signatureInput)
          .digest();
        const actualSig = Buffer.from(parts[2]!, "base64url");
        if (expectedSig.length !== actualSig.length) return undefined;
        if (!timingSafeEqual(expectedSig, actualSig)) return undefined;
      } else if (alg === "RS256" || alg === "ES256") {
        const actualSig = Buffer.from(parts[2]!, "base64url");
        const verifyWithKey = (key: any): boolean => {
          const v = createVerify(alg === "RS256" ? "RSA-SHA256" : "SHA256");
          v.update(signatureInput);
          try {
            // JWS ES256 signatures are raw IEEE P1363 R||S values rather than
            // ASN.1 DER sequences.
            return alg === "ES256"
              ? v.verify({ key, dsaEncoding: "ieee-p1363" }, actualSig)
              : v.verify(key, actualSig);
          } catch {
            return false;
          }
        };

        if (options.jwksUri) {
          const kid = header.kid;
          let keys = await fetchJwks(false);
          let candidates = kid ? keys.filter((k: any) => k?.kid === kid) : keys;
          if (candidates.length === 0) {
            keys = await fetchJwks(true);
            candidates = kid
              ? keys.filter(
                  (k: unknown) => (k as { kid?: unknown })?.kid === kid,
                )
              : keys;
          }
          if (candidates.length === 0) return undefined;
          let ok = false;
          for (const jwk of candidates) {
            const pub = jwkToPublicKey(jwk);
            if (!pub) continue;
            if (verifyWithKey(pub)) {
              ok = true;
              break;
            }
          }
          if (!ok) return undefined;
        } else {
          if (!options.publicKey) return undefined;
          if (!verifyWithKey(options.publicKey)) return undefined;
        }
      } else {
        return undefined;
      }

      // Check standard temporal claims
      const now = Math.floor(Date.now() / 1000);
      if (typeof payload.exp === "number" && now > payload.exp + tolerance) {
        return undefined;
      }
      if (typeof payload.nbf === "number" && now < payload.nbf - tolerance) {
        return undefined;
      }

      // Check issuer
      if (options.issuer && payload.iss !== options.issuer) {
        return undefined;
      }

      // Check audience
      if (options.audience) {
        const aud = payload.aud;
        const audMatches = Array.isArray(aud)
          ? aud.includes(options.audience)
          : aud === options.audience;
        if (!audMatches) return undefined;
      }

      let principal: InboundPrincipalConfig | undefined;
      if (options.mapClaims) {
        principal = validatePrincipal(await options.mapClaims(payload));
      } else {
        let tenantId: string | undefined;
        if (options.tenantClaim !== undefined) {
          tenantId = readStringClaim(payload, options.tenantClaim);
        } else if (options.requireExplicitClaimMapping !== true) {
          tenantId =
            readStringClaim(payload, "tenantId") ??
            readStringClaim(payload, "tid");
        }
        tenantId ??= options.fallbackTenantId;
        if (tenantId === undefined) {
          return {
            failure: true,
            code: "TENANT_REQUIRED",
            message:
              "Tenant context required: the token has no tenant claim and no fallback tenant is configured",
          };
        }
        const principalId =
          typeof payload.sub === "string"
            ? payload.sub
            : typeof payload.principalId === "string"
              ? payload.principalId
              : "jwt-caller";
        let scopes: string[] = [];
        if (Array.isArray(payload.scopes)) {
          scopes = payload.scopes.filter(
            (s): s is string => typeof s === "string",
          );
        } else if (Array.isArray(payload.scp)) {
          scopes = payload.scp.filter(
            (s): s is string => typeof s === "string",
          );
        } else if (typeof payload.scope === "string") {
          scopes = payload.scope.split(" ").filter(Boolean);
        }

        const email =
          typeof payload.email === "string" && payload.email.trim().length > 0
            ? payload.email.trim().toLowerCase()
            : undefined;
        principal = validatePrincipal({
          tenantId,
          principalId,
          scopes,
          ...(email !== undefined ? { email } : {}),
        });
      }

      if (!principal) return undefined;

      const scopes = principal.scopes ?? [];
      const context: ToolContext = {
        requestId: `inbound-${Date.now()}`,
        tenantId: principal.tenantId,
        principal: {
          id: principal.principalId,
          scopes,
          ...(principal.email !== undefined
            ? { attributes: { email: principal.email } }
            : {}),
        },
      };

      const authInfo: AuthInfo = {
        token,
        clientId: principal.principalId,
        scopes,
        extra: {
          tenantId: principal.tenantId,
          principalId: principal.principalId,
        },
      };

      return { context, authInfo };
    },
  };
}

/**
 * Supabase Auth preset options. `supabaseUrl` derives the project's JWKS URI
 * (`<url>/auth/v1/.well-known/jwks.json`) and issuer (`<url>/auth/v1`);
 * `jwksUri`/`issuer`/`audience` override those defaults. Tenant identity must
 * be mapped explicitly through `tenantClaim`, `mapClaims`, or a configured
 * `fallbackTenantId`; otherwise construction fails and verified tokens without
 * a tenant return `TENANT_REQUIRED`.
 */
export interface SupabaseJwtVerifierOptions extends Omit<
  JwtVerifierOptions,
  | "secret"
  | "publicKey"
  | "jwksUri"
  | "issuer"
  | "audience"
  | "tenantClaim"
  | "requireExplicitClaimMapping"
> {
  /** Supabase project URL, for example `https://<ref>.supabase.co`. */
  supabaseUrl?: string | undefined;
  /** Explicit JWKS URL override. */
  jwksUri?: string | undefined;
  /** Expected issuer override (defaults to `<supabaseUrl>/auth/v1`). */
  issuer?: string | undefined;
  /** Expected audience (defaults to `authenticated`). */
  audience?: string | undefined;
  /** Explicit tenant claim (supports dotted paths such as `app_metadata.organization_id`). */
  tenantClaim?: string | undefined;
}

function normalizeSupabaseUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new TypeError("Supabase URL must be a non-empty http(s) URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TypeError("Supabase URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TypeError("Supabase URL must use http or https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError(
      "Supabase URL must not include credentials, query string, or fragment",
    );
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

/**
 * Creates an inbound verifier preset for Supabase Auth access tokens. It wraps
 * {@link createJwtVerifier} with Supabase's JWKS, issuer, and `authenticated`
 * audience defaults and always requires an explicit tenant mapping so a
 * verified token without tenant context fails closed with `TENANT_REQUIRED`.
 */
export function createSupabaseJwtVerifier(
  options: SupabaseJwtVerifierOptions,
): InboundAuthVerifier {
  if (!options || typeof options !== "object") {
    throw new TypeError("Supabase JWT verifier options must be an object");
  }
  const supabaseUrl = normalizeSupabaseUrl(options.supabaseUrl);
  const explicitJwksUri = options.jwksUri?.trim();
  if (options.jwksUri !== undefined && !explicitJwksUri) {
    throw new TypeError("Supabase JWT jwksUri must be a non-empty URL");
  }
  const jwksUri =
    explicitJwksUri ??
    (supabaseUrl ? `${supabaseUrl}/auth/v1/.well-known/jwks.json` : undefined);
  if (!jwksUri) {
    throw new TypeError(
      "Supabase JWT verification requires supabaseUrl or jwksUri",
    );
  }
  const issuer =
    options.issuer !== undefined
      ? options.issuer
      : supabaseUrl
        ? `${supabaseUrl}/auth/v1`
        : undefined;
  const audience = (
    options.audience !== undefined ? options.audience : "authenticated"
  ).trim();

  return createJwtVerifier({
    jwksUri,
    ...(options.jwksCacheTtlMs !== undefined
      ? { jwksCacheTtlMs: options.jwksCacheTtlMs }
      : {}),
    ...(options.fetchJwks !== undefined
      ? { fetchJwks: options.fetchJwks }
      : {}),
    ...(issuer !== undefined ? { issuer } : {}),
    audience,
    ...(options.clockToleranceSeconds !== undefined
      ? { clockToleranceSeconds: options.clockToleranceSeconds }
      : {}),
    ...(options.tenantClaim !== undefined
      ? { tenantClaim: options.tenantClaim }
      : {}),
    ...(options.fallbackTenantId !== undefined
      ? { fallbackTenantId: options.fallbackTenantId }
      : {}),
    ...(options.mapClaims !== undefined
      ? { mapClaims: options.mapClaims }
      : {}),
    requireExplicitClaimMapping: true,
  });
}

/**
 * Combines multiple verifiers, trying each in sequence until one succeeds.
 */
export function createCompositeVerifier(
  verifiers: InboundAuthVerifier[],
): InboundAuthVerifier {
  const allHeaders = verifiers.flatMap((v) => v.headerNames ?? []);
  const seen = new Set<string>();
  const headerNames: string[] = [];
  for (const h of allHeaders) {
    const trimmed = h.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      headerNames.push(trimmed);
    }
  }

  return {
    headerNames,
    async verify(request) {
      for (const verifier of verifiers) {
        const result = await verifier.verify(request);
        if (result) return result;
      }
      return undefined;
    },
  };
}

export interface InboundJwtVerifierOptions extends JwtVerifierOptions {
  /** Selects a built-in provider preset. `supabase` derives JWKS/issuer defaults. */
  provider?: "supabase" | undefined;
  /** Supabase project URL; presence also enables the Supabase preset. */
  supabaseUrl?: string | undefined;
}

export interface InboundVerifierFactoryOptions {
  tokens?: Record<string, InboundPrincipalConfig> | undefined;
  apiKeys?: Record<string, InboundPrincipalConfig> | undefined;
  apiKeyHeader?: string | undefined;
  jwt?: InboundJwtVerifierOptions | undefined;
}

export interface InboundVerifierSettings {
  /**
   * The deployment isolates tenants (dynamic gateway). JWT verification then
   * requires an explicit tenant mapping instead of reading implicit claims.
   */
  readonly multiTenant?: boolean | undefined;
  /**
   * Explicitly configured fallback tenant (`tenant` config key or `--tenant`).
   * Only applies to JWTs that carry no tenant claim of their own.
   */
  readonly fallbackTenantId?: string | undefined;
}

/**
 * Creates a composite verifier from configured token maps, API keys, or JWT options.
 */
export function createInboundVerifier(
  options: InboundVerifierFactoryOptions,
  settings?: InboundVerifierSettings,
): InboundAuthVerifier | undefined {
  const verifiers: InboundAuthVerifier[] = [];
  if (options.tokens && Object.keys(options.tokens).length > 0) {
    verifiers.push(createBearerTokenVerifier({ tokens: options.tokens }));
  }
  if (options.apiKeys && Object.keys(options.apiKeys).length > 0) {
    verifiers.push(
      createApiKeyVerifier({
        headerName: options.apiKeyHeader,
        keys: options.apiKeys,
      }),
    );
  }
  const jwt = options.jwt;
  if (jwt && (jwt.provider === "supabase" || jwt.supabaseUrl !== undefined)) {
    verifiers.push(
      createSupabaseJwtVerifier({
        ...(jwt.supabaseUrl !== undefined
          ? { supabaseUrl: jwt.supabaseUrl }
          : {}),
        ...(jwt.jwksUri !== undefined ? { jwksUri: jwt.jwksUri } : {}),
        ...(jwt.jwksCacheTtlMs !== undefined
          ? { jwksCacheTtlMs: jwt.jwksCacheTtlMs }
          : {}),
        ...(jwt.fetchJwks !== undefined ? { fetchJwks: jwt.fetchJwks } : {}),
        ...(jwt.issuer !== undefined ? { issuer: jwt.issuer } : {}),
        ...(jwt.audience !== undefined ? { audience: jwt.audience } : {}),
        ...(jwt.clockToleranceSeconds !== undefined
          ? { clockToleranceSeconds: jwt.clockToleranceSeconds }
          : {}),
        ...(jwt.tenantClaim !== undefined
          ? { tenantClaim: jwt.tenantClaim }
          : {}),
        ...(settings?.fallbackTenantId !== undefined
          ? { fallbackTenantId: settings.fallbackTenantId }
          : {}),
        ...(jwt.mapClaims !== undefined ? { mapClaims: jwt.mapClaims } : {}),
      }),
    );
  } else if (
    jwt &&
    (jwt.secret || jwt.publicKey || jwt.jwksUri !== undefined)
  ) {
    verifiers.push(
      createJwtVerifier({
        ...jwt,
        ...(settings?.fallbackTenantId !== undefined
          ? { fallbackTenantId: settings.fallbackTenantId }
          : {}),
        ...(settings?.multiTenant === true
          ? { requireExplicitClaimMapping: true }
          : {}),
      }),
    );
  }
  if (verifiers.length === 0) return undefined;
  if (verifiers.length === 1) return verifiers[0];
  return createCompositeVerifier(verifiers);
}

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) return value[0];
      return value;
    }
  }
  return undefined;
}
