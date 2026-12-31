import type { FastifyServerOptions } from "fastify";

const SENSITIVE_KEY_RE =
  /(authorization|cookie|password|passwd|secret|token|api[_-]?key|signature|credential)/i;
const SENSITIVE_TEXT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]"],
  [
    /(\b(?:token|access_token|refresh_token|api_key|apikey|secret|password|passwd)=)[^&\s]+/gi,
    "$1[REDACTED]",
  ],
  [
    /((?:postgres(?:ql)?|redis|rediss):\/\/[^:\s/]+:)[^@\s/]+(@)/gi,
    "$1[REDACTED]$2",
  ],
];

export function redactSensitiveText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSensitiveText(value);
  if (typeof value !== "object") return value;
  if (depth >= 8) return "[Truncated]";
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY_RE.test(key)
      ? "[REDACTED]"
      : sanitizeValue(nested, depth + 1);
  }
  return out;
}

export const API_LOGGER_OPTIONS: FastifyServerOptions["logger"] = {
  level: process.env.LOG_LEVEL?.trim() || "info",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'req.headers["x-api-key"]',
      'req.headers["x-supabase-auth"]',
      "*.authorization",
      "*.cookie",
      "*.password",
      "*.secret",
      "*.token",
      "*.apiKey",
      "*.api_key",
    ],
    censor: "[REDACTED]",
  },
};

export function writeStructuredError(
  msg: string,
  error: unknown,
  extra?: Record<string, unknown>,
): void {
  const payload = {
    level: 50,
    time: Date.now(),
    service: process.env.PROJECT_NAME?.trim() || "chain-mcp",
    version: process.env.VERSION?.trim() || undefined,
    msg: redactSensitiveText(msg),
    error:
      error instanceof Error
        ? {
            name: error.name,
            message: redactSensitiveText(error.message),
            stack: error.stack ? redactSensitiveText(error.stack) : undefined,
          }
        : redactSensitiveText(String(error)),
    ...(extra ? (sanitizeValue(extra) as Record<string, unknown>) : {}),
  };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}
