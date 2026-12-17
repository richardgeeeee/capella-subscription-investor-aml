import { NextResponse } from 'next/server';
import { validateToken } from '@/lib/token';
import { createAndStoreVerificationCode } from '@/lib/session';
import { sendVerificationEmail } from '@/lib/email';
import { countRecentCodesForEmail } from '@/db';
import { rateLimit, clientIp } from '@/lib/security';

export async function POST(request: Request) {
  if (!rateLimit(`send-code:ip:${clientIp(request)}`, 10, 15 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many requests, please try again later' }, { status: 429 });
  }
  const body = await request.json().catch(() => ({}));
  const { token, email } = body;

  if (!token || !email) {
    return NextResponse.json({ error: 'token and email are required' }, { status: 400 });
  }

  const result = validateToken(token);
  if (!result.valid) {
    return NextResponse.json({ error: `Link is ${result.reason}` }, { status: 400 });
  }

  // Enforce pre-set email if configured
  if (result.link!.investor_email && result.link!.investor_email.toLowerCase() !== email.toLowerCase()) {
    return NextResponse.json({ error: 'This link is restricted to the pre-set email address. / 此链接仅限预设邮箱使用。' }, { status: 403 });
  }

  if (countRecentCodesForEmail(String(email).trim().toLowerCase(), 60) >= 5) {
    return NextResponse.json({ error: 'Too many codes requested, please try again later' }, { status: 429 });
  }

  const code = createAndStoreVerificationCode(result.link!.id, email);

  try {
    await sendVerificationEmail(email, code, result.link!.investor_name);
  } catch (err) {
    console.error('Failed to send verification email:', err);
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
