/**
 * Which origin an admin Google OAuth flow runs on.
 *
 * The state/PKCE cookie set by /api/admin/auth/login is host-only, so the
 * Google callback must land on the SAME host that started the login, or the
 * callback correctly rejects it as "Invalid login state". Previously the
 * callback was always BASE_URL, which broke logins started on any other
 * domain (e.g. a custom domain when BASE_URL is the Railway default domain).
 *
 * Rules:
 * - The canonical origin is BASE_URL.
 * - ADMIN_AUTH_ORIGINS (optional, comma-separated) lists additional origins
 *   allowed to complete OAuth on themselves. Each needs its own
 *   `<origin>/api/admin/auth` registered as a redirect URI in Google Cloud.
 * - A request's Host is only ever MATCHED against these configured origins;
 *   it is never used to build a URL directly, so a spoofed Host header cannot
 *   steer the redirect anywhere unconfigured.
 */

const DEFAULT_BASE_URL = 'http://localhost:3000';

function normalizeOrigin(value: string): string | null {
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    // Plain http is only acceptable for local development.
    if (u.protocol === 'http:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Origin of BASE_URL (path and trailing slash ignored). */
export function getCanonicalOrigin(): string {
  return normalizeOrigin(process.env.BASE_URL || DEFAULT_BASE_URL) || DEFAULT_BASE_URL;
}

/** Canonical origin first, then any valid ADMIN_AUTH_ORIGINS entries. */
export function getAllowedAuthOrigins(): string[] {
  const origins = [getCanonicalOrigin()];
  for (const entry of (process.env.ADMIN_AUTH_ORIGINS || '').split(',')) {
    if (!entry.trim()) continue;
    const o = normalizeOrigin(entry);
    if (o && !origins.includes(o)) origins.push(o);
  }
  return origins;
}

/** Host the browser addressed, as reported by the edge proxy or Host header. */
export function getRequestHost(request: Request): string | null {
  const raw = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!raw) return null;
  const first = raw.split(',')[0].trim().toLowerCase();
  return first || null;
}

/**
 * The configured origin whose host matches this request, or null when the
 * request arrived on a host that is not allowed to run OAuth itself.
 */
export function resolveAuthOrigin(request: Request): string | null {
  const host = getRequestHost(request);
  if (!host) return null;
  return getAllowedAuthOrigins().find(o => new URL(o).host === host) || null;
}

export function adminAuthRedirectUri(origin: string): string {
  return `${origin}/api/admin/auth`;
}
