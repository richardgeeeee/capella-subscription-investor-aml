import { cookies } from 'next/headers';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_SECONDS,
  createAdminToken,
  verifyAdminToken,
  type AdminSession,
} from './admin-token';

export {
  ADMIN_COOKIE_NAME,
  createAdminToken,
  verifyAdminToken,
  verifyApiKey,
  timingSafeEqualStr,
  isAllowedAdminEmail,
  type AdminSession,
} from './admin-token';

export async function getAdminSession(): Promise<AdminSession | null> {
  const cookieStore = await cookies();
  return verifyAdminToken(cookieStore.get(ADMIN_COOKIE_NAME)?.value);
}

export async function verifyAdminSession(): Promise<boolean> {
  return !!(await getAdminSession());
}

export async function setAdminCookie(session: AdminSession): Promise<boolean> {
  const token = createAdminToken(session);
  if (!token) return false;
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: ADMIN_SESSION_TTL_SECONDS,
    path: '/',
  });
  return true;
}

export async function clearAdminCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(ADMIN_COOKIE_NAME);
}
