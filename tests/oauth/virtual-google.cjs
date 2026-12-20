/**
 * TEST-ONLY preload: a virtual Google OAuth server.
 *
 * Loaded with `node --require tests/oauth/virtual-google.cjs server.js`.
 * Replaces globalThis.fetch for Google's token and userinfo endpoints ONLY;
 * any other URL goes to the real fetch. It is never imported by app code.
 *
 * The test harness acts as Google's authorize page: it reads the
 * authorization request the app produced and mints `code`, which carries
 * (opaquely, as base64url JSON) the code_challenge, redirect_uri and test
 * user the "consent" was granted for. The token endpoint then enforces, as
 * Google does:
 *   - grant_type / client_id / client_secret match the configured client
 *   - redirect_uri equals the one used in the authorization request
 *   - SHA256(code_verifier) equals the code_challenge (PKCE S256)
 *   - each code is redeemed at most once
 * Every call is appended as one JSON line to $VIRTUAL_GOOGLE_LOG.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const realFetch = globalThis.fetch;
const redeemed = new Set();
const tokens = new Map();

function log(entry) {
  if (process.env.VIRTUAL_GOOGLE_LOG) {
    fs.appendFileSync(process.env.VIRTUAL_GOOGLE_LOG, JSON.stringify(entry) + '\n');
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function tokenEndpoint(body) {
  const p = new URLSearchParams(body);
  const fail = (reason) => {
    log({ endpoint: 'token', ok: false, reason, redirect_uri: p.get('redirect_uri') });
    return json(400, { error: 'invalid_grant', error_description: reason });
  };
  if (p.get('grant_type') !== 'authorization_code') return fail('grant_type');
  if (p.get('client_id') !== process.env.GOOGLE_CLIENT_ID) return fail('client_id');
  if (p.get('client_secret') !== process.env.GOOGLE_CLIENT_SECRET) return fail('client_secret');

  const code = p.get('code') || '';
  let grant;
  try {
    grant = JSON.parse(Buffer.from(code, 'base64url').toString('utf8'));
  } catch {
    return fail('malformed_code');
  }
  if (redeemed.has(code)) return fail('code_reused');
  if (p.get('redirect_uri') !== grant.redirect_uri) return fail('redirect_uri_mismatch');
  const verifier = p.get('code_verifier') || '';
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  if (!verifier || challenge !== grant.code_challenge) return fail('pkce_mismatch');

  redeemed.add(code);
  const accessToken = crypto.randomBytes(16).toString('hex');
  tokens.set(accessToken, grant.user);
  log({ endpoint: 'token', ok: true, redirect_uri: grant.redirect_uri });
  return json(200, { access_token: accessToken, id_token: 'virtual', expires_in: 3600, token_type: 'Bearer', scope: 'openid email profile' });
}

function userinfoEndpoint(headers) {
  const auth = new Headers(headers || {}).get('authorization') || '';
  const user = tokens.get(auth.replace(/^Bearer\s+/i, ''));
  log({ endpoint: 'userinfo', ok: !!user });
  if (!user) return json(401, { error: 'invalid_token' });
  return json(200, user);
}

globalThis.fetch = async function virtualGoogleFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === TOKEN_URL) return tokenEndpoint(typeof init.body === 'string' ? init.body : String(init.body));
  if (url === USERINFO_URL) return userinfoEndpoint(init.headers);
  return realFetch(input, init);
};
