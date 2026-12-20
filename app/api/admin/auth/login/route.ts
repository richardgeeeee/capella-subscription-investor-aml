import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getGoogleAuthUrl } from '@/lib/google-oauth';

const OAUTH_COOKIE = 'capella_oauth';

// SECURITY (F179585): bind the OAuth flow to this browser with a random `state`
// and a PKCE code_verifier, both kept in a short-lived httpOnly cookie.
export async function GET() {
  const baseUrl = process.env.BASE_URL || 'http://localhost:3000';
  const redirectUri = `${baseUrl}/api/admin/auth`;

  const state = crypto.randomBytes(32).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  const res = NextResponse.redirect(getGoogleAuthUrl(redirectUri, state, challenge));
  res.cookies.set(OAUTH_COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60,
    path: '/api/admin/auth',
  });
  return res;
}
