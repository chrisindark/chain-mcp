import {
  createSupabaseJwtVerifier,
  isInboundAuthFailure,
  type InboundAuthVerifier,
} from "@chainmcp/server";

import type { ApiConfig, AuthenticatedUser } from "./types.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthRequestLike {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly url: string;
  readonly method: string;
}

export interface RequestAuthenticator {
  authenticate(
    request: AuthRequestLike,
  ): Promise<AuthenticatedUser | undefined>;
}

function readHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

export function createSupabaseAuthenticator(
  config: Pick<
    ApiConfig,
    | "supabaseUrl"
    | "supabaseJwksUri"
    | "supabaseJwtIssuer"
    | "supabaseJwtAudience"
  >,
  options?: {
    readonly fetchJwks?: (
      url: string,
    ) => Promise<{ keys?: unknown[] } | unknown>;
  },
): RequestAuthenticator {
  const verifier: InboundAuthVerifier = createSupabaseJwtVerifier({
    ...(config.supabaseUrl !== undefined
      ? { supabaseUrl: config.supabaseUrl }
      : {}),
    ...(config.supabaseJwksUri !== undefined
      ? { jwksUri: config.supabaseJwksUri }
      : {}),
    ...(config.supabaseJwtIssuer !== undefined
      ? { issuer: config.supabaseJwtIssuer }
      : {}),
    audience: config.supabaseJwtAudience,
    ...(options?.fetchJwks !== undefined
      ? { fetchJwks: options.fetchJwks }
      : {}),
    // Control-plane users may belong to zero or multiple tenants, so tenant
    // authorization is enforced strictly via chain_mcp.tenant_members rather
    // than trusting a mutable JWT metadata claim.
    mapClaims: (claims) => {
      const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
      if (!UUID_PATTERN.test(sub)) {
        return undefined;
      }
      const email =
        typeof claims.email === "string" && claims.email.trim().length > 0
          ? claims.email.trim().toLowerCase()
          : undefined;
      return {
        tenantId: `user:${sub}`,
        principalId: sub,
        scopes: [],
        ...(email !== undefined ? { email } : {}),
      };
    },
  });

  return createAuthenticatorFromVerifier(verifier);
}

export function createAuthenticatorFromVerifier(
  verifier: InboundAuthVerifier,
): RequestAuthenticator {
  return {
    async authenticate(
      request: AuthRequestLike,
    ): Promise<AuthenticatedUser | undefined> {
      const authorization = readHeader(request.headers, "authorization");
      if (!authorization) {
        return undefined;
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(request.url, "http://127.0.0.1");
      } catch {
        return undefined;
      }
      const outcome = await verifier.verify({
        headers: { authorization },
        url: parsedUrl,
        method: request.method,
      });
      if (!outcome || isInboundAuthFailure(outcome)) {
        return undefined;
      }
      const principalId = outcome.context.principal.id.trim();
      if (!UUID_PATTERN.test(principalId)) {
        return undefined;
      }
      const email = outcome.context.principal.attributes?.email?.trim();
      return {
        id: principalId.toLowerCase(),
        ...(email ? { email: email.toLowerCase() } : {}),
      };
    },
  };
}

/**
 * Fail-closed authenticator used when Supabase Auth env vars are not set yet
 * (for example during local Docker preflight before Supabase is wired).
 */
export function createUnconfiguredAuthenticator(): RequestAuthenticator {
  return {
    async authenticate(): Promise<AuthenticatedUser | undefined> {
      return undefined;
    },
  };
}
