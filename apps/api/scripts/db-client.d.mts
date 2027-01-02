export declare const API_ROOT: string;
export declare const MIGRATIONS_DIR: string;
export declare const DEFAULT_APP_DB_ROLE: string;
export declare const DEFAULT_APP_DB_PASSWORD: string;

export declare function resolveAppDbRole(): string;
export declare function isProductionRuntime(
  env?: Record<string, string | undefined>,
): boolean;
export declare function assertAppDbPasswordAllowed(
  password: string,
  env?: Record<string, string | undefined>,
): void;
export declare function stripSslQueryParams(connectionString: string): string;
export declare function resolveDatabaseSsl(
  connectionString: string,
): boolean | { rejectUnauthorized: boolean; ca?: string | Buffer };
export declare function resolveMigrationDatabaseUrl(): string;
export declare function applyRolePassword(
  client: {
    query: (
      text: string,
      values?: unknown[],
    ) => Promise<{ rows: Array<Record<string, unknown>> }>;
  },
  role: string,
  password: string,
): Promise<void>;

export declare function parseMigrationArgs(args?: string[]): {
  statusOnly: boolean;
  target: string | null;
};

export declare function resolveMigrationTarget(
  files: string[],
  target: string,
): string;

export declare function selectMigrationsUpTo(
  files: string[],
  target: string,
): string[];
