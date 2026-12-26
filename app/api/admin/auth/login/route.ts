import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getGoogleAuthUrl } from '@/lib/google-oauth';
import { adminAuthRedirectUri, getCanonicalOrigin, resolveAuthOrigin } from '@/lib/auth-origin';

const OAUTH_COOKIE = 'capella_oauth';
const NO_STORE = { 'Cache-Control': 'no-store' };

// SECURITY (F179585): bind the OAuth flow to this browser with a random `state`
// and a PKCE code_verifier, both kept in a short-lived httpOnly cookie.
//
// That cookie is host-only, so the flow must start on the same host Google
// will call back to. A login started on a host that is not an allowed OAuth
// origin (e.g. a custom domain while BASE_URL is the Railway domain) is first
// bounced to the canonical origin's login endpoint, so state is still issued
// and verified on one host. `bounced=1` prevents a redirect loop if the
// proxy reports an unexpected host.
export async function GET(request: Request) {
  let origin = resolveAuthOrigin(request);

  if (!origin) {
    const alreadyBounced = new URL(request.url).searchParams.get('bounced') === '1';
    if (!alreadyBounced) {
      return NextResponse.redirect(`${getCanonicalOrigin()}/api/admin/auth/login?bounced=1`, {
        status: 307,
        headers: NO_STORE,
      });
    }
    // Host still unrecognised after one bounce: behave exactly as before.
    origin = getCanonicalOrigin();
  }

  const state = crypto.randomBytes(32).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  const res = NextResponse.redirect(getGoogleAuthUrl(adminAuthRedirectUri(origin), state, challenge), {
    status: 307,
    headers: NO_STORE,
  });
  res.cookies.set(OAUTH_COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60,
    path: '/api/admin/auth',
  });
  return res;
}
