// Run: npx tsx --test lib/auth-origin.test.ts
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getAllowedAuthOrigins, getCanonicalOrigin, resolveAuthOrigin } from './auth-origin';

const DEFAULT_HOST = 'app-production.up.railway.app';
const CUSTOM_HOST = 'kyc.example.com';

function req(headers: Record<string, string>): Request {
  return new Request('http://0.0.0.0:3000/api/admin/auth/login', { headers });
}

beforeEach(() => {
  process.env.BASE_URL = `https://${DEFAULT_HOST}`;
  delete process.env.ADMIN_AUTH_ORIGINS;
});

test('canonical origin ignores path and trailing slash', () => {
  process.env.BASE_URL = `https://${DEFAULT_HOST}/`;
  assert.equal(getCanonicalOrigin(), `https://${DEFAULT_HOST}`);
  process.env.BASE_URL = `https://${DEFAULT_HOST}/some/path`;
  assert.equal(getCanonicalOrigin(), `https://${DEFAULT_HOST}`);
});

test('default config: only BASE_URL host may run OAuth', () => {
  assert.equal(resolveAuthOrigin(req({ host: DEFAULT_HOST })), `https://${DEFAULT_HOST}`);
  assert.equal(resolveAuthOrigin(req({ host: CUSTOM_HOST })), null);
});

test('x-forwarded-host takes precedence and is case-insensitive', () => {
  assert.equal(
    resolveAuthOrigin(req({ host: 'internal:3000', 'x-forwarded-host': DEFAULT_HOST.toUpperCase() })),
    `https://${DEFAULT_HOST}`,
  );
});

test('ADMIN_AUTH_ORIGINS enables the custom domain on itself', () => {
  process.env.ADMIN_AUTH_ORIGINS = `https://${CUSTOM_HOST}`;
  assert.equal(resolveAuthOrigin(req({ host: CUSTOM_HOST })), `https://${CUSTOM_HOST}`);
  assert.equal(resolveAuthOrigin(req({ host: DEFAULT_HOST })), `https://${DEFAULT_HOST}`);
});

test('spoofed or unlisted hosts never resolve', () => {
  process.env.ADMIN_AUTH_ORIGINS = `https://${CUSTOM_HOST}`;
  for (const host of ['evil.com', `${CUSTOM_HOST}.evil.com`, `evil.${CUSTOM_HOST}`, `${CUSTOM_HOST}:8443`, '']) {
    assert.equal(resolveAuthOrigin(req(host ? { host } : {})), null, host);
  }
});

test('invalid or non-https allowlist entries are dropped', () => {
  process.env.ADMIN_AUTH_ORIGINS = `http://${CUSTOM_HOST}, not a url, javascript:alert(1), ,https://ok.example.com/path`;
  assert.deepEqual(getAllowedAuthOrigins(), [`https://${DEFAULT_HOST}`, 'https://ok.example.com']);
});

test('http is accepted only for localhost (dev)', () => {
  process.env.BASE_URL = 'http://localhost:3123';
  assert.equal(resolveAuthOrigin(req({ host: 'localhost:3123' })), 'http://localhost:3123');
});
