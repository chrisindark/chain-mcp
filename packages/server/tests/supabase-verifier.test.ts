import {
  createSign,
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  createInboundVerifier,
  createJwtVerifier,
  createSupabaseJwtVerifier,
  isInboundAuthFailure,
  type InboundAuthOutcome,
  type InboundAuthResult,
} from "../src/index.js";

function expectSuccess(
  outcome: InboundAuthOutcome | undefined,
): InboundAuthResult {
  if (!outcome || isInboundAuthFailure(outcome)) {
    throw new Error("expected a successful authentication outcome");
  }
  return outcome;
}

function bearer(token: string): {
  headers: { authorization: string };
} {
  return { headers: { authorization: `Bearer ${token}` } };
}

function signRs256(
  payload: Record<string, unknown>,
  privateKey: KeyObject,
  kid = "supabase-key",
): string {
  const header = { alg: "RS256", typ: "JWT", kid };
  const b64Header = Buffer.from(JSON.stringify(header)).toString("base64url");
  const b64Payload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sign = createSign("RSA-SHA256");
  sign.update(`${b64Header}.${b64Payload}`);
  const signature = sign.sign(privateKey).toString("base64url");
  return `${b64Header}.${b64Payload}.${signature}`;
}

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "supabase-key";
const fetchJwks = vi.fn(async () => ({ keys: [jwk] }));

function signEs256(
  payload: Record<string, unknown>,
  privateKey: KeyObject,
  kid = "supabase-ec-key",
): string {
  const header = { alg: "ES256", typ: "JWT", kid };
  const b64Header = Buffer.from(JSON.stringify(header)).toString("base64url");
  const b64Payload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = cryptoSign(
    "sha256",
    Buffer.from(`${b64Header}.${b64Payload}`),
    {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    },
  ).toString("base64url");
  return `${b64Header}.${b64Payload}.${signature}`;
}

const now = () => Math.floor(Date.now() / 1000);

function supabasePayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sub: "user-123",
    email: "user@example.com",
    iss: "https://proj.supabase.co/auth/v1",
    aud: "authenticated",
    app_metadata: { organization_id: "tenant-oregon" },
    exp: now() + 300,
    ...overrides,
  };
}

describe("createSupabaseJwtVerifier", () => {
  it("derives JWKS, issuer, and authenticated audience from supabaseUrl", async () => {
    fetchJwks.mockClear();
    const verifier = createSupabaseJwtVerifier({
      supabaseUrl: "https://proj.supabase.co/",
      tenantClaim: "app_metadata.organization_id",
      fetchJwks,
    });

    const result = await verifier.verify(
      bearer(signRs256(supabasePayload(), privateKey)),
    );
    const success = expectSuccess(result);
    expect(fetchJwks).toHaveBeenCalledWith(
      "https://proj.supabase.co/auth/v1/.well-known/jwks.json",
    );
    expect(success.context.tenantId).toBe("tenant-oregon");
    expect(success.context.principal.id).toBe("user-123");
    expect(success.context.principal.attributes).toEqual({
      email: "user@example.com",
    });
    expect(success.authInfo?.extra).toEqual({
      tenantId: "tenant-oregon",
      principalId: "user-123",
    });
  });

  it("verifies Supabase ES256 (P-256) tokens through JWKS", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const ecJwk = pair.publicKey.export({ format: "jwk" });
    ecJwk.kid = "supabase-ec-key";
    const ecFetchJwks = vi.fn(async () => ({ keys: [ecJwk] }));
    const verifier = createSupabaseJwtVerifier({
      supabaseUrl: "https://proj.supabase.co",
      tenantClaim: "app_metadata.organization_id",
      fetchJwks: ecFetchJwks,
    });

    const result = await verifier.verify(
      bearer(
        signEs256(supabasePayload({ aud: "authenticated" }), pair.privateKey),
      ),
    );
    expect(expectSuccess(result).context.tenantId).toBe("tenant-oregon");
  });

  it("rejects wrong issuer, wrong audience, and missing tenant claim fail-closed", async () => {
    const verifier = createSupabaseJwtVerifier({
      supabaseUrl: "https://proj.supabase.co",
      tenantClaim: "app_metadata.tenant_id",
      fetchJwks,
    });

    expect(
      await verifier.verify(
        bearer(
          signRs256(
            supabasePayload({
              iss: "https://evil.supabase.co/auth/v1",
              app_metadata: { tenant_id: "tenant-oregon" },
            }),
            privateKey,
          ),
        ),
      ),
    ).toBeUndefined();
    expect(
      await verifier.verify(
        bearer(
          signRs256(
            supabasePayload({
              aud: "anon",
              app_metadata: { tenant_id: "tenant-oregon" },
            }),
            privateKey,
          ),
        ),
      ),
    ).toBeUndefined();

    const missing = await verifier.verify(
      bearer(signRs256(supabasePayload({ app_metadata: {} }), privateKey)),
    );
    expect(isInboundAuthFailure(missing)).toBe(true);
    expect(missing).toMatchObject({
      failure: true,
      code: "TENANT_REQUIRED",
    });
  });

  it("supports explicit overrides and rejects invalid preset configuration", () => {
    const verifier = createSupabaseJwtVerifier({
      supabaseUrl: "https://proj.supabase.co",
      jwksUri: "https://custom.example.com/jwks.json",
      issuer: "https://custom.example.com/auth/v1",
      audience: "supabase-authenticated",
      tenantClaim: "org_id",
      fetchJwks,
    });
    expect(verifier.headerNames).toEqual(["Authorization"]);

    expect(() =>
      createSupabaseJwtVerifier({ tenantClaim: "org_id", fetchJwks }),
    ).toThrow(/supabaseUrl or jwksUri/);
    expect(() =>
      createSupabaseJwtVerifier({ supabaseUrl: "ftp://proj.supabase.co" }),
    ).toThrow(/http or https/);
    expect(() =>
      createSupabaseJwtVerifier({ supabaseUrl: "   ", tenantClaim: "org_id" }),
    ).toThrow(/non-empty/);
    expect(() =>
      createSupabaseJwtVerifier({ supabaseUrl: "https://proj.supabase.co" }),
    ).toThrow(/explicit tenant mapping/);
    expect(() =>
      createSupabaseJwtVerifier({
        supabaseUrl: "https://proj.supabase.co",
        tenantClaim: "   ",
      }),
    ).toThrow(/tenantClaim/);
  });

  it("wires the Supabase preset and JWKS-only configuration through createInboundVerifier", async () => {
    const preset = createInboundVerifier({
      jwt: {
        provider: "supabase",
        supabaseUrl: "https://proj.supabase.co",
        tenantClaim: "app_metadata.organization_id",
        fetchJwks,
      },
    });
    expect(preset).toBeDefined();
    const presetResult = await preset!.verify(
      bearer(signRs256(supabasePayload(), privateKey)),
    );
    expect(expectSuccess(presetResult).context.tenantId).toBe("tenant-oregon");

    const jwksOnly = createInboundVerifier({
      jwt: {
        jwksUri: "https://proj.supabase.co/auth/v1/.well-known/jwks.json",
        issuer: "https://proj.supabase.co/auth/v1",
        audience: "authenticated",
        tenantClaim: "app_metadata.organization_id",
        fetchJwks,
      },
    });
    expect(jwksOnly).toBeDefined();
    const jwksResult = await jwksOnly!.verify(
      bearer(signRs256(supabasePayload(), privateKey)),
    );
    expect(expectSuccess(jwksResult).context.tenantId).toBe("tenant-oregon");
  });

  it("keeps the existing createJwtVerifier API unchanged for non-Supabase tokens", async () => {
    const plain = createJwtVerifier({
      jwksUri: "https://proj.supabase.co/auth/v1/.well-known/jwks.json",
      issuer: "https://proj.supabase.co/auth/v1",
      audience: "authenticated",
      tenantClaim: "app_metadata.organization_id",
      fetchJwks,
    });
    const result = await plain.verify(
      bearer(signRs256(supabasePayload(), privateKey)),
    );
    expect(expectSuccess(result).context.tenantId).toBe("tenant-oregon");
  });
});
