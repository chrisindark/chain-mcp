export const MIN_PASSWORD_LENGTH = 8;

export function validateNewPassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  return null;
}

/**
 * Ensures post-auth redirects stay on the same origin (rejects protocol-relative
 * `//evil.example`, absolute URLs, and empty values).
 */
export function safeRedirectPath(
  candidate: string | null | undefined,
  fallback: string = "/dashboard",
): string {
  if (!candidate) return fallback;
  const trimmed = candidate.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\r") ||
    trimmed.includes("\n")
  ) {
    return fallback;
  }
  return trimmed;
}

export function buildAuthCallbackUrl(origin: string, nextPath: string): string {
  const safeNext = safeRedirectPath(nextPath);
  const base = origin.replace(/\/+$/, "");
  return `${base}/auth/callback?next=${encodeURIComponent(safeNext)}`;
}

export function isEmailNotConfirmedMessage(message: string): boolean {
  return /email not confirmed|email_not_confirmed/i.test(message);
}
