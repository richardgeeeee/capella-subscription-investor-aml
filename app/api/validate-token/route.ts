import { NextRequest, NextResponse } from 'next/server';
import { validateToken } from '@/lib/token';
import { rateLimit, clientIp } from '@/lib/security';

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token');
  if (!token) {
    return NextResponse.json({ valid: false, reason: 'no_token' }, { status: 400 });
  }

  if (!rateLimit(`validate-token:ip:${clientIp(request)}`, 30, 15 * 60 * 1000)) {
    return NextResponse.json({ valid: false, reason: 'rate_limited' }, { status: 429 });
  }

  const result = validateToken(token);

  if (!result.valid) {
    return NextResponse.json({ valid: false, reason: result.reason });
  }

  // SECURITY (F179571): unauthenticated endpoint — do not disclose investor
  // name, type or internal linkId.
  return NextResponse.json({ valid: true });
}
