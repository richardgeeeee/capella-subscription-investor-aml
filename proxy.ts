import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_COOKIE_NAME, verifyAdminToken, verifyApiKey } from '@/lib/admin-token';

/**
 * Defense in depth for the admin surface (F179584 / F179570 / F179620 / F179621).
 * Every /api/admin/* request needs a valid signed admin session (or the admin
 * API key), except the OAuth login/callback endpoints. Each route still checks
 * auth itself; this gate makes sure one forgotten check cannot expose data.
 */
const PUBLIC_ADMIN_API = new Set(['/api/admin/auth', '/api/admin/auth/login', '/api/admin/session']);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const authed =
    !!verifyAdminToken(request.cookies.get(ADMIN_COOKIE_NAME)?.value) || verifyApiKey(request);

  if (pathname.startsWith('/api/admin')) {
    if (PUBLIC_ADMIN_API.has(pathname) || authed) return NextResponse.next();
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (pathname.startsWith('/admin') && pathname !== '/admin/login') {
    if (authed) return NextResponse.next();
    return NextResponse.redirect(new URL('/admin/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/admin/:path*', '/admin/:path*'],
};
