import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { setAdminCookie, clearAdminCookie, isAllowedAdminEmail, timingSafeEqualStr } from '@/lib/admin-auth';
import { exchangeCodeForTokens, getGoogleUserInfo, isTrustedGoogleUser } from '@/lib/google-oauth';
import { adminAuthRedirectUri, getCanonicalOrigin, resolveAuthOrigin } from '@/lib/auth-origin';

const OAUTH_COOKIE = 'capella_oauth';

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const { action } = body;

  if (action === 'logout') {
    await clearAdminCookie();
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
}

// Google OAuth callback
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  // The callback completes on the allowed origin it was reached on; the host-only
  // state cookie can only be present if the login also started on this host.
  const baseUrl = resolveAuthOrigin(request) || getCanonicalOrigin();
  const redirectUri = adminAuthRedirectUri(baseUrl);
  const fail = (msg: string) => NextResponse.redirect(`${baseUrl}/admin/login?error=${encodeURIComponent(msg)}`);

  // One-shot: read and clear the state/PKCE cookie regardless of outcome.
  const cookieStore = await cookies();
  const stored = cookieStore.get(OAUTH_COOKIE)?.value || '';
  cookieStore.delete({ name: OAUTH_COOKIE, path: '/api/admin/auth' });

  if (error) return fail(error);
  if (!code) return fail('no_code');

  // SECURITY (F179585): reject callbacks whose state does not match this browser's login.
  const [expectedState, codeVerifier] = stored.split('.');
  if (!state || !expectedState || !codeVerifier || !timingSafeEqualStr(state, expectedState)) {
    return fail('Invalid login state, please try again');
  }

  try {
    const tokens = await exchangeCodeForTokens(code, redirectUri, codeVerifier);
    const userInfo = await getGoogleUserInfo(tokens.access_token);

    if (!isTrustedGoogleUser(userInfo) || !isAllowedAdminEmail(userInfo.email)) {
      return fail('Only authorised @capella-capital.com accounts are allowed');
    }

    const ok = await setAdminCookie({
      email: userInfo.email.toLowerCase(),
      name: userInfo.name || userInfo.email,
      picture: userInfo.picture,
    });
    if (!ok) return fail('Server misconfigured: ADMIN_SESSION_SECRET not set');

    return NextResponse.redirect(`${baseUrl}/admin`);
  } catch (err) {
    console.error('Google OAuth error:', err);
    return fail('Authentication failed');
  }
}
