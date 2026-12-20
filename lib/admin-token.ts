import crypto from 'crypto';

/**
 * Signed admin session tokens (no next/headers dependency, so proxy.ts can use it).
 *
 * SECURITY (F179584 / F179570): the admin cookie used to be plain JSON that the
 * server trusted after JSON.parse, so anyone could forge `capella_admin` and
 * become an admin. It is now an HMAC-SHA256 signed, expiring token.
 * The signing key is ADMIN_SESSION_SECRET — a NEW variable on purpose, so the
 * leaked SESSION_SECRET can never be used to mint admin sessions. If it is
 * missing or shorter than 32 chars, every admin session is rejected (fail closed).
 */

export const ADMIN_COOKIE_NAME = 'capella_admin';
export const ADMIN_SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const ALLOWED_DOMAIN = 'capella-capital.com';

export interface AdminSession {
  email: string;
  name: string;
  picture?: string;
}

interface SignedPayload extends AdminSession {
  iat: number;
  exp: number;
}

function getSigningKey(): Buffer | null {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    console.error('[admin-auth] ADMIN_SESSION_SECRET missing or shorter than 32 chars — admin login disabled');
    return null;
  }
  return Buffer.from(secret, 'utf8');
}

function sign(data: string, key: Buffer): string {
  return crypto.createHmac('sha256', key).update(data).digest('base64url');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function isAllowedAdminEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const lower = email.toLowerCase();
  if (!lower.endsWith(`@${ALLOWED_DOMAIN}`)) return false;
  // Optional explicit allowlist: ADMIN_EMAILS="a@capella-capital.com,b@capella-capital.com"
  const allow = process.env.ADMIN_EMAILS;
  if (allow && allow.trim()) {
    const list = allow.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    return list.includes(lower);
  }
  return true;
}

export function createAdminToken(session: AdminSession): string | null {
  const key = getSigningKey();
  if (!key) return null;
  const now = Math.floor(Date.now() / 1000);
  const payload: SignedPayload = {
    email: session.email,
    name: session.name,
    picture: session.picture,
    iat: now,
    exp: now + ADMIN_SESSION_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body, key)}`;
}

/** Verify a raw cookie value. Exported so proxy.ts can reuse it. */
export function verifyAdminToken(token: string | undefined | null): AdminSession | null {
  if (!token) return null;
  const key = getSigningKey();
  if (!key) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  if (!timingSafeEqualStr(mac, sign(body, key))) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedPayload;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (!isAllowedAdminEmail(payload.email) || typeof payload.name !== 'string' || !payload.name) return null;
    return { email: payload.email, name: payload.name, picture: payload.picture };
  } catch {
    return null;
  }
}

export function verifyApiKey(request: Request): boolean {
  const apiKey = request.headers.get('x-api-key');
  const expected = process.env.ADMIN_API_KEY;
  // Require a reasonably long key so an empty/short env value never authenticates.
  if (!apiKey || !expected || expected.length < 32) return false;
  return timingSafeEqualStr(apiKey, expected);
}

