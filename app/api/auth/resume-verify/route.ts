import { NextResponse } from 'next/server';
import { getLinksByEmail } from '@/db';
import { verifyCodeAndCreateSession, setSessionCookie } from '@/lib/session';
import { rateLimit, clientIp } from '@/lib/security';

export async function POST(request: Request) {
  if (!rateLimit(`resume-verify:ip:${clientIp(request)}`, 20, 15 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many attempts, please try again later' }, { status: 429 });
  }

  const body = await request.json().catch(() => ({}));
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!email || !code) {
    return NextResponse.json({ error: 'email and code are required' }, { status: 400 });
  }

  // The link is resolved server-side from the email; clients never see linkId.
  const link = getLinksByEmail(email)[0];
  const sessionToken = link ? verifyCodeAndCreateSession(link.id, email, code) : null;
  if (!link || !sessionToken) {
    return NextResponse.json({ error: 'Invalid or expired code' }, { status: 400 });
  }

  await setSessionCookie(sessionToken);
  return NextResponse.json({ success: true, token: link.token });
}
