# Authentication and Credential Management

ChainMcp enforces strict separation between **inbound MCP client authorization** and **upstream API credentials**.

## 1. Principles

1. **Separation of Concerns:** Inbound caller identity (`ToolContext.principal`, `ToolContext.tenantId`) governs whether an MCP client is permitted to discover and invoke a tool. Upstream credentials (`apiKey`, `http` basic/bearer, `oauth2`) authenticate the server when communicating with upstream HTTP APIs.
2. **Untrusted Caller Input:** MCP tool arguments cannot supply or override authorization headers or cookies. Reserved headers (`authorization`, `cookie`, etc.) are prohibited in caller parameter inputs.
3. **Encrypted at Rest:** Upstream credentials stored persistently are encrypted with authenticated ciphers (AES-256-GCM) with random IVs and integrity tags.
4. **Fail Closed:** Missing, invalid, or expired credentials reject the invocation with `RuntimeError("AUTH_REQUIRED")` or `RuntimeError("AUTH_FORBIDDEN")` without exposing credential values or upstream details.
5. **No Credential Leaks:** Telemetry, metrics events, logs, and client errors never contain credentials, refresh tokens, or authorization headers.

## 2. Inbound Authorization

The inbound authorization stage runs immediately after tool resolution and before argument validation:

```ts
import { InMemoryToolRuntime } from "@chainmcp/core";
import { OperationScopeAuthorizer } from "@chainmcp/auth";

const runtime = new InMemoryToolRuntime({
  authorizer: new OperationScopeAuthorizer(),
});
```

`OperationScopeAuthorizer` verifies that every scope declared in `tool.operation.requiredScopes` is present in `context.principal.scopes`. In multi-tenant runtimes, tenancy boundaries are enforced structurally before the authorizer is called.

### Inbound Verifiers and Principal Shape

Inbound HTTP transports authenticate incoming MCP requests using verifiers (`createBearerTokenVerifier`, `createApiKeyVerifier`, `createJwtVerifier`, `createSupabaseJwtVerifier`).

Every authenticated caller is mapped to an `InboundPrincipalConfig`:

- `tenantId` (`string`, required): Non-empty tenant identifier.
- `principalId` (`string`, required): Non-empty caller identity.
- `scopes` (`string[]`, optional): Declared permissions granted to this principal (defaults to `[]`).

```ts
export interface InboundPrincipalConfig {
  tenantId: string;
  principalId: string;
  scopes?: string[] | undefined;
}
```

#### Verification and Lookup Invariants

1. **Own-property credential lookup:** Verifier credential maps (`tokens` and `keys`) evaluate credentials using own-property semantics (`Object.hasOwn`). Prototype properties (such as `constructor`, `__proto__`, `toString`, `valueOf`, or `hasOwnProperty`) are never matched.
2. **Fail-closed principal validation:** Configured token/key records, custom verification callbacks (`verifyToken`, `verifyKey`), and JWT claim mappers (`mapClaims`) are strictly validated against `InboundPrincipalConfig`. If a candidate principal is nullish, non-object, lacks a non-empty `tenantId` or `principalId`, or contains invalid scopes, verification returns `undefined` (unauthenticated). The runtime never fabricates an empty principal.
3. **Exact credential lookup:** Token and API key lookups are exact matches; credentials are not case-folded. Empty or whitespace-only credentials reject before lookup.
4. **No implicit 'default' tenant fallback:** A verified JWT with no tenant claim and no configured fallback is rejected as `TENANT_REQUIRED`. Built-in verifiers return an `InboundAuthFailure` (`{ failure: true, code: "TENANT_REQUIRED", message }`) instead of a generic `undefined`, and the HTTP transport answers `401` with `error.data.code: "TENANT_REQUIRED"`. The rejection happens even when `requireInboundAuth` is `false`, because a credential that verified but cannot be scoped must not downgrade to an anonymous caller. The server and dynamic gateway never assign callers an implicit `"default"` tenant.
5. **Tenant resolution precedence:** An authenticated tenant claim always wins over an explicitly configured fallback (`authTenant ?? explicitTenant`). The fallback is `tenant` in configuration or `--tenant <id>`; it reaches JWT verification as `fallbackTenantId` and applies only to tokens that carry no tenant claim. When no tenant can be resolved, the gateway emits a `tenant_resolution_failed` audit event and rejects with `TENANT_REQUIRED`.
6. **Explicit JWT tenant mapping:** By default `createJwtVerifier` reads `tenantId`, then `tid`. Deployments using a different claim set `tenantClaim` (or supply `mapClaims` programmatically); when `tenantClaim` is set, the implicit claims are ignored. A blank `tenantClaim` or `fallbackTenantId` throws at construction.

```yaml
auth:
  inbound:
    jwt:
      secret: "${JWT_SECRET}"
      issuer: https://auth.example.com
      tenantClaim: org_id
```

The dynamic gateway runs in multi-tenant mode and refuses to start with JWT verification unless tenant identity is mapped explicitly: `auth.inbound.jwt.tenantClaim`, a programmatic `mapClaims`, or an explicit `tenant` fallback is required. Implicit `tenantId`/`tid` claims are not consulted in that mode.

### Supabase JWKS preset

`createSupabaseJwtVerifier` wraps `createJwtVerifier` with Supabase Auth defaults: it derives `jwksUri` (`<supabaseUrl>/auth/v1/.well-known/jwks.json`) and `issuer` (`<supabaseUrl>/auth/v1`), defaults `audience` to `authenticated`, and verifies ES256/RS256 tokens from the project JWKS. Tenant identity is always explicit (`tenantClaim`, `mapClaims`, or `fallbackTenantId`); `tenantClaim` supports dotted paths to nested claims such as `app_metadata.organization_id` (nexestate) or `app_metadata.tenant_id`. A verified token without tenant context rejects with `TENANT_REQUIRED`.

```yaml
auth:
  inbound:
    jwt:
      provider: supabase
      supabaseUrl: https://<project-ref>.supabase.co
      tenantClaim: app_metadata.organization_id
```

`provider: supabase` is also implied when `supabaseUrl` is set, and `jwksUri`/`issuer`/`audience` remain individually overridable.

## 3. Encrypted Secret Storage

The `@chainmcp/auth` package provides an authenticated secret store abstraction:

```ts
import {
  EncryptedSecretStore,
  InMemorySecretStore,
  buildCredentialStoreKey,
} from "@chainmcp/auth";

const rawStore = new InMemorySecretStore();
const secretStore = new EncryptedSecretStore({
  store: rawStore,
  activeKeyId: "key-2026-v1",
  keys: {
    "key-2026-v1": process.env.CHAINMCP_ENCRYPTION_KEY!,
  },
});

const key = buildCredentialStoreKey({
  tenantId: "tenant-1",
  schemeName: "api_key",
});
await secretStore.set(key, "secret-upstream-key");
const plain = await secretStore.get(key);
```

Store keys are restricted to `[a-zA-Z0-9_:./-]`. Tenant, principal, scheme, and scope values come from deployment identity systems and may contain other characters, so derive keys with `buildCredentialStoreKey` (and `buildOAuthTokenStoreKey` for the token cache) instead of interpolating identifiers into a key string. Both helpers base64url-encode each segment and replace over-long keys with a stable digest, so a value can never break the key grammar or collide with another segment.

### Encryption Properties

- **Cipher:** AES-256-GCM authenticated encryption.
- **Key Ring:** Supports multiple 256-bit keys indexed by ID.
- **Nonce/IV:** Unique 96-bit (12-byte) cryptographically random IV for each write.
- **Authentication Tag:** 128-bit (16-byte) GCM tag verified before returning plaintext.
- **AAD Binding:** The storage key name is bound as Additional Authenticated Data (AAD), preventing ciphertexts from being swapped across different keys.
- **Key Rotation:** Secrets can be decrypted by any key present in the ring, and re-encrypted with `rotate(key, targetKeyId)`.

## 4. Pluggable Upstream Credential Providers

Upstream credentials implement the `UpstreamCredential` union:

- `apiKey`: injected into headers, query parameters, or cookies.
- `http`: `bearer` or `basic` authentication headers.
- `oauth2`: bearer tokens with expiration timestamps and scopes.

### Supported and Unsupported Upstream Schemes

The compiler and runtime distinguish between schemes that can be satisfied by upstream credential providers and schemes that cannot:

- **Supported Schemes:**
  - `apiKey`: Transmitted in `header`, `query`, or `cookie`. Satisfiable via static secrets, environment variables, or encrypted secret store.
  - `http`: `bearer` or `basic` authentication headers.
  - `oauth2`: `clientCredentials` grant flow, obtaining and caching tokens with automated expiration management.
- **Unsupported Schemes:**
  - `mutualTLS`: Client certificates are not supported by executor credential providers. Compiling a contract declaring `mutualTLS` in strict mode (`strict: true`, default) emits a diagnostic with code `UNSUPPORTED_SECURITY_SCHEME` and fails compilation/validation. In permissive mode (`strict: false`), it emits a warning recorded in `manifest.warnings`.
  - `openIdConnect`: Dynamic discovery via `openIdConnectUrl` and automated client token exchange are not implemented. Declaring `openIdConnect` in strict mode emits `UNSUPPORTED_SECURITY_SCHEME` and fails compilation/validation. In permissive mode, it emits a warning recorded in `manifest.warnings`. Upstream APIs using OIDC tokens should declare `oauth2` client credentials or `http` bearer schemes instead.

### Available Providers

1. **`StaticCredentialProvider`:** Injects hardcoded or programmatically derived credentials.
2. **`EnvCredentialProvider`:** Resolves secrets from environment variables (e.g. `CHAINMCP_AUTH_<SCHEME>`).
3. **`SecretStoreCredentialProvider`:** Reads credentials securely from an `EncryptedSecretStore`.
4. **`CompositeCredentialProvider`:** Evaluates an ordered list of providers, returning the first matching credential.

All providers return `UpstreamCredential` values, and every value is validated with `normalizeUpstreamCredential` before use: a credential with an unknown `type`, a missing secret, an invalid `location`, or a malformed optional field is treated as unresolved and fails closed as `AUTH_REQUIRED` rather than reaching request construction. This matters because providers are deployment code; the type system cannot vouch for what a third-party provider returns.

### Tenant scoping

`SecretStoreCredentialProvider` looks up `buildCredentialStoreKey({ tenantId, schemeName })` only. A tenant without its own secret does **not** fall back to a deployment-wide secret, so one tenant can never authenticate with another tenant's shared credential. Single-tenant deployments that intentionally keep one credential per scheme can opt in:

```ts
new SecretStoreCredentialProvider({
  store: secretStore,
  allowGlobalFallback: true, // then falls back to buildCredentialStoreKey({ schemeName })
});
```

Provide `deriveStoreKey` when a deployment stores credentials under its own key layout.

```ts
import {
  CompositeCredentialProvider,
  EnvCredentialProvider,
  SecretStoreCredentialProvider,
} from "@chainmcp/auth";

const credentialProvider = new CompositeCredentialProvider([
  new SecretStoreCredentialProvider({ store: secretStore }),
  new EnvCredentialProvider(),
]);
```

### Secret references in configuration

The CLI and generated servers resolve `${VAR}` and `${VAR:-default}` in
designated credential fields before schema validation. This is the only
credential-source mechanism built into the configuration schema; the `type: env`
upstream provider remains available for scheme-based lookup.

```yaml
auth:
  inbound:
    tokens:
      "${INBOUND_TOKEN}":
        tenantId: tenant-1
        principalId: client-1
    jwt:
      secret: "${JWT_SECRET}"
  upstream:
    providers:
      - type: oauth
        tokenUrl: https://auth.example.com/oauth/token
        clientId: chainmcp
        clientSecret: "${OAUTH_CLIENT_SECRET}"
```

Supported fields are the keys of `auth.inbound.tokens` and
`auth.inbound.apiKeys`, `auth.inbound.jwt.secret`, static upstream credential
values, `auth.upstream.providers[].clientSecret`,
`auth.upstream.providers[].keys.*`, `cache.redis.url`, `rateLimit.redis.url`,
and their `redis.tls.key`. Other fields are never interpolated.

A missing variable with no default fails startup with `SECRET_UNRESOLVED` and
names the field and variable; an empty environment value is treated as unset.
Resolved values are never logged. `chainmcp config explain` prints the resolved
configuration with secrets replaced by `[REDACTED]`.

## 5. OAuth 2.0 & Token Lifecycle

`OAuthClientCredentialsProvider` handles upstream APIs requiring OAuth 2.0:

```ts
import { OAuthClientCredentialsProvider } from "@chainmcp/auth";

const oauthProvider = new OAuthClientCredentialsProvider({
  tokenUrl: "https://auth.example.com/oauth/token",
  clientId: process.env.OAUTH_CLIENT_ID!,
  clientSecret: process.env.OAUTH_CLIENT_SECRET!,
  scopes: ["catalog:read"],
  expirySkewSeconds: 30, // Refresh 30s before actual expiration
  allowedTokenHosts: ["auth.example.com"], // exact host allowlist
  tokenStore: secretStore, // Persist token cache across restarts
});
```

- **Client Credentials Grant:** Obtains tokens with the client credentials grant. A client credentials token has no refresh token, so expiry means re-acquiring it.
- **Expiry Management:** Uses `expires_in` to compute `expiresAt` and refreshes tokens before they expire. A response without `expires_in` is cached until `invalidate` is called.
- **Token Endpoint Policy:** The token endpoint is an outbound destination like any upstream host. Inside `@chainmcp/executor`, the provider inherits the executor's resolver and pinned transport, so token requests get the same exact host allowlist, HTTPS requirement, private-address rejection, DNS pinning, peer verification, redirect refusal, and response cap as API requests. Used standalone, the built-in fetcher requires `allowedTokenHosts` (or an explicit `allowAnyTokenHost: true`), refuses redirects and URL credentials, requires HTTPS unless `allowInsecureHttp` is set, and caps the response; it cannot pin the resolved address, so the executor path is the hardened one.
- **Token Cache Keys:** Entries are stored under `buildOAuthTokenStoreKey(...)`, partitioned by tenant, principal, scheme name, and the normalized scope set, and encoded so any identifier is a legal store key. Read and write failures on the token store bypass the cache instead of failing the call.
- **Invalidation:** `invalidate(tenantId?, schemeName?, principalId?)` drops matching in-memory entries and deletes their persistent copies; with no arguments it clears every token this instance knows about. `SecretStore` has no scan operation, so a token written by another process that this instance never loaded cannot be enumerated; for cross-process revocation, delete `buildOAuthTokenStoreKey(...)` from the shared store or rely on token expiry.

## 6. Upstream Executor Integration

`@chainmcp/executor` binds the `credentialProvider` to tool definitions:

```ts
import { createUpstreamExecutor } from "@chainmcp/executor";

const executor = createUpstreamExecutor({
  baseUrl: "https://api.example.com",
  allowedHosts: ["api.example.com"],
  credentialProvider,
});
```

For every operation:

- The executor evaluates the contract's `CompiledAuthenticationPolicy`.
- It processes OR alternatives in order, satisfying all ANDed schemes within an alternative.
- Provider output is validated against the credential shapes; invalid material counts as unresolved.
- OAuth token requests run through the executor's outbound policy and pinned transport, not the platform fetch.
- Upon successful resolution, headers or query parameters are attached and validated against size caps.
- If no alternative is met and the operation is not anonymous, it rejects with `RuntimeError("AUTH_REQUIRED")`.

Caller arguments can never override `authorization`, `cookie`, or any reserved header, and credential injection happens after declared parameters are mapped, so inbound identity cannot influence upstream credentials.
