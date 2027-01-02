export declare const API_ROOT: string;

export declare function resolveEnvFiles(
  nodeEnv?: string,
  explicitEnvFile?: string,
): string[];

export interface LoadApiEnvOptions {
  rootDir?: string;
  env?: Record<string, string | undefined>;
  nodeEnv?: string;
  explicitEnvFile?: string;
}

export declare function loadApiEnv(options?: LoadApiEnvOptions): string[];
