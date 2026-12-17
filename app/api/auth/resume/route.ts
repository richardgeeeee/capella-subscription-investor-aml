import { NextResponse } from 'next/server';
import { getLinksByEmail, countRecentCodesForEmail } from '@/db';
import { createAndStoreVerificationCode } from '@/lib/session';
import { sendVerificationEmail } from '@/lib/email';
import { rateLimit, clientIp } from '@/lib/security';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// SECURITY (F179571): the response is identical whether or not the email is an
// investor, and no internal linkId is ever returned. Sends are rate limited.
export async function POST(request: Request) {
  if (!rateLimit(`resume:ip:${clientIp(request)}`, 10, 15 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many requests, please try again later' }, { status: 429 });
  }

  const body = await request.json().catch(() => ({}));
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_RE.test(email) || email.length > 254) {
    return NextResponse.json({ error: 'A valid email is required' }, { status: 400 });
  }

  const generic = NextResponse.json({ success: true });

  const links = getLinksByEmail(email);
  if (links.length === 0) return generic;

  // At most 5 codes per email per hour.
  if (countRecentCodesForEmail(email, 60) >= 5) return generic;

  const link = links[0];
  const code = createAndStoreVerificationCode(link.id, email);
  try {
    await sendVerificationEmail(email, code, link.investor_name);
  } catch (err) {
    console.error('Failed to send verification email:', err);
  }
  return generic;
}
