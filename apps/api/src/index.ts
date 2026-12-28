export { buildApp, type BuildAppDependencies } from "./app.js";
export {
  createAuthenticatorFromVerifier,
  createSupabaseAuthenticator,
  createUnconfiguredAuthenticator,
  type AuthRequestLike,
  type RequestAuthenticator,
} from "./auth.js";
export {
  BundleExportError,
  exportBundleZip,
  intersectAllowedHosts,
  resolveBundleDestination,
  type BundleDestinationPolicy,
} from "./bundle-export.js";
export {
  inferDatabaseSsl,
  loadApiConfig,
  stripSslQueryParams,
} from "./config.js";
export { PostgresApiRepository, RepositoryConflictError } from "./db.js";
export {
  CORRELATION_ID_HEADER,
  REQUEST_ID_HEADER,
  SAFE_CORRELATION_ID_RE,
  correlationStorage,
  genReqId,
  getCorrelationId,
  getRequestId,
  registerCorrelation,
  resolveCorrelationId,
  resolveRequestId,
  type RequestCorrelationContext,
} from "./plugins/correlation.js";
export { pingRedisUrl } from "./readiness.js";
export { createVercelHandler, type VercelNodeHandler } from "./vercel.js";
export type { HealthCheckFn } from "./routes/health.js";
export type {
  ApiConfig,
  ApiRepository,
  AuthenticatedUser,
  BundleRecord,
  BundleRevisionRecord,
  CompiledToolSummary,
  ContractRecord,
  ContractRevisionRecord,
  TenantRecord,
  TenantRole,
} from "./types.js";
