/**
 * End-to-end simulation of admin Google login across a default and a custom
 * domain, against the real production build (`next build` standalone output)
 * with a virtual Google (tests/oauth/virtual-google.mjs). No network access,
 * no real credentials: client id/secret and session secret are random per run.
 *
 * Run:  npm run build && npm run test:oauth
 *
 * Hosts are simulated with the Host header on 127.0.0.1. The harness is a
 * minimal browser: a per-host cookie jar honouring host-only scope, Path,
 * Secure, Max-Age/Expires deletion. It follows redirects itself and plays
 * Google's authorize page.
 *
 * Not covered: Railway's edge proxy (real Host / X-Forwarded-* behaviour,
 * TLS), real Google round trip, real browser cookie policies.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STANDALONE = path.join(ROOT, '.next', 'standalone');
const PRELOAD = pathToFileURL(path.join(ROOT, 'tests', 'oauth', 'virtual-google.mjs')).href;

const DEFAULT_HOST = 'localhost'; // stands in for the Railway default domain
const CUSTOM_HOST = 'subscription.example.test'; // stands in for the custom domain
const EVIL_HOST = 'evil.example.net';

const ADMIN = {
  id: '1001', email: 'test.admin@capella-capital.com', verified_email: true,
  hd: 'capella-capital.com', name: 'Test Admin', picture: '',
};

// ---------------------------------------------------------------- server ---
async function startServer({ port, adminAuthOrigins }) {
  if (!fs.existsSync(path.join(STANDALONE, 'server.js'))) {
    throw new Error('Missing .next/standalone/server.js — run `npm run build` first');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-e2e-'));
  const logFile = path.join(dir, 'virtual-google.log');
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    BASE_URL: `http://${DEFAULT_HOST}:${port}`,
    ADMIN_AUTH_ORIGINS: adminAuthOrigins || '',
    ADMIN_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    GOOGLE_CLIENT_ID: `virtual-${crypto.randomBytes(4).toString('hex')}.apps.googleusercontent.com`,
    GOOGLE_CLIENT_SECRET: crypto.randomBytes(16).toString('hex'),
    DATABASE_PATH: path.join(dir, 'kyc.db'),
    UPLOAD_DIR: path.join(dir, 'uploads'),
    TEMPLATE_DIR: path.join(dir, 'templates'),
    VIRTUAL_GOOGLE_LOG: logFile,
  };
  const child = spawn(process.execPath, ['--import', PRELOAD, 'server.js'], { cwd: STANDALONE, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });

  for (let i = 0; i < 100; i++) {
    try {
      await rawRequest({ port, host: `${DEFAULT_HOST}:${port}`, path: '/api/admin/session' });
      break;
    } catch {
      if (child.exitCode !== null) throw new Error(`server exited:\n${output}`);
      await new Promise(r => setTimeout(r, 100));
    }
  }
  return {
    port, env, dir,
    clientId: env.GOOGLE_CLIENT_ID,
    googleCalls: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []),
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise(r => (child.exitCode !== null ? r() : child.once('exit', r)));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function rawRequest({ port, host, path: p, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { host, ...headers } }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// --------------------------------------------------------------- browser ---
class Browser {
  constructor(port) {
    this.port = port;
    this.jar = []; // { host, name, value, path, secure, httpOnly, sameSite, maxAge }
  }

  static isSecureContext(url) {
    return url.protocol === 'https:' || url.hostname === 'localhost';
  }

  cookiesFor(url) {
    return this.jar.filter(c =>
      c.host === url.hostname
      && (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))
      && (!c.secure || Browser.isSecureContext(url)));
  }

  cookie(hostname, name) {
    return this.jar.find(c => c.host === hostname && c.name === name);
  }

  store(url, setCookies) {
    for (const line of setCookies || []) {
      const [pair, ...attrs] = line.split(';').map(s => s.trim());
      const eq = pair.indexOf('=');
      const c = { host: url.hostname, name: pair.slice(0, eq), value: pair.slice(eq + 1), path: '/', secure: false, httpOnly: false, sameSite: null, maxAge: null, expired: false };
      for (const a of attrs) {
        const [k, v = ''] = a.split('=');
        const key = k.toLowerCase();
        if (key === 'path') c.path = v;
        else if (key === 'secure') c.secure = true;
        else if (key === 'httponly') c.httpOnly = true;
        else if (key === 'samesite') c.sameSite = v.toLowerCase();
        else if (key === 'max-age') { c.maxAge = Number(v); if (c.maxAge <= 0) c.expired = true; }
        else if (key === 'expires' && new Date(v).getTime() <= Date.now()) c.expired = true;
        else if (key === 'domain') throw new Error(`unexpected Domain attribute on ${c.name}: cookies must stay host-only`);
      }
      if (c.secure && !Browser.isSecureContext(url)) continue; // browsers drop these
      this.jar = this.jar.filter(x => !(x.host === c.host && x.name === c.name && x.path === c.path));
      if (!c.expired && c.value !== '') this.jar.push(c);
    }
  }

  /** One request to a logical URL (any host), routed to the local server. */
  async get(href, extraHeaders = {}) {
    const url = new URL(href);
    const cookie = this.cookiesFor(url).map(c => `${c.name}=${c.value}`).join('; ');
    const res = await rawRequest({
      port: this.port, host: url.host, path: url.pathname + url.search,
      headers: { ...(cookie ? { cookie } : {}), ...extraHeaders },
    });
    const setCookies = [].concat(res.headers['set-cookie'] || []);
    this.store(url, setCookies);
    return { url, status: res.status, location: res.headers.location || null, setCookies, headers: res.headers, body: res.body };
  }
}

// -------------------------------------------------------- virtual Google ---
function googleAuthorize(authUrl, { clientId, user = ADMIN, challengeOverride } = {}) {
  const u = new URL(authUrl);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth', 'must redirect to Google authorize');
  const q = u.searchParams;
  assert.equal(q.get('client_id'), clientId);
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('hd'), 'capella-capital.com');
  assert.equal(q.get('code_challenge_method'), 'S256', 'PKCE S256 required');
  assert.match(q.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/, 'S256 challenge is 43 base64url chars');
  assert.match(q.get('state') || '', /^[A-Za-z0-9_-]{43}$/, 'state is 32 random bytes base64url');
  const redirectUri = q.get('redirect_uri');
  const code = Buffer.from(JSON.stringify({
    code_challenge: challengeOverride || q.get('code_challenge'),
    redirect_uri: redirectUri,
    user,
    nonce: crypto.randomBytes(8).toString('hex'),
  })).toString('base64url');
  return { redirectUri, state: q.get('state'), challenge: q.get('code_challenge'), code };
}

/** Full login: start URL -> (bounce) -> Google -> callback. Returns a trace. */
async function login(browser, startUrl, server, opts = {}) {
  const trace = { hops: [] };
  let res = await browser.get(startUrl);
  trace.hops.push(res);
  while (res.status === 307 && !res.location.startsWith('https://accounts.google.com/')) {
    res = await browser.get(res.location);
    trace.hops.push(res);
    assert.ok(trace.hops.length < 5, 'redirect loop');
  }
  assert.equal(res.status, 307);
  trace.loginHost = res.url.host;
  trace.oauthCookie = browser.cookie(res.url.hostname, 'capella_oauth');
  const grant = googleAuthorize(res.location, { clientId: server.clientId, ...opts });
  trace.grant = grant;
  const cbUrl = new URL(opts.callbackOrigin ? `${opts.callbackOrigin}/api/admin/auth` : grant.redirectUri);
  cbUrl.searchParams.set('code', grant.code);
  cbUrl.searchParams.set('state', opts.state !== undefined ? opts.state : grant.state);
  if (opts.state === null) cbUrl.searchParams.delete('state');
  trace.callbackUrl = cbUrl.href;
  trace.callback = await browser.get(cbUrl.href);
  return trace;
}

const errorOf = (res) => new URL(res.location).searchParams.get('error');
const tokenCalls = (server) => server.googleCalls().filter(c => c.endpoint === 'token');

async function sessionOn(browser, origin) {
  const r = await browser.get(`${origin}/api/admin/session`);
  return { status: r.status, body: r.status === 200 ? JSON.parse(r.body) : null };
}

// =================================================================== tests ===
describe('Scenario A — default config (no ADMIN_AUTH_ORIGINS)', () => {
  let server; let DEFAULT; let CUSTOM; let EVIL;
  before(async () => {
    server = await startServer({ port: 3301 });
    DEFAULT = `http://${DEFAULT_HOST}:${server.port}`;
    CUSTOM = `https://${CUSTOM_HOST}`;
    EVIL = `https://${EVIL_HOST}`;
  });
  after(async () => server && server.stop());

  test('A1 default domain: login -> Google -> callback -> admin session', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server);
    assert.equal(t.hops.length, 1, 'no bounce on the default domain');
    assert.equal(t.grant.redirectUri, `${DEFAULT}/api/admin/auth`);
    // state/PKCE cookie: host-only on the same host the callback goes to
    assert.ok(t.oauthCookie, 'capella_oauth set');
    assert.equal(t.oauthCookie.host, new URL(t.grant.redirectUri).hostname, 'cookie host == redirect_uri host');
    assert.equal(t.oauthCookie.path, '/api/admin/auth');
    assert.equal(t.oauthCookie.httpOnly, true);
    assert.equal(t.oauthCookie.secure, true);
    assert.equal(t.oauthCookie.sameSite, 'lax');
    assert.equal(t.oauthCookie.maxAge, 600);
    const [state, verifier] = t.oauthCookie.value.split('.');
    assert.equal(state, t.grant.state, 'cookie state == authorize state');
    assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'), t.grant.challenge, 'cookie verifier matches PKCE challenge');
    // callback
    assert.equal(t.callback.status, 307);
    assert.equal(t.callback.location, `${DEFAULT}/admin`);
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_oauth'), undefined, 'state cookie is one-shot');
    const admin = b.cookie(DEFAULT_HOST, 'capella_admin');
    assert.ok(admin && admin.httpOnly && admin.secure && admin.path === '/');
    assert.deepEqual((await sessionOn(b, DEFAULT)).body.email, ADMIN.email);
    assert.equal((await b.get(`${DEFAULT}/api/admin/links`)).status, 200);
    assert.deepEqual(tokenCalls(server).at(-1), { endpoint: 'token', ok: true, redirect_uri: `${DEFAULT}/api/admin/auth` });
  });

  test('A2 custom domain: bounced once to default, completes there (the production bug)', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${CUSTOM}/api/admin/auth/login`, server);
    assert.equal(t.hops[0].status, 307);
    assert.equal(t.hops[0].location, `${DEFAULT}/api/admin/auth/login?bounced=1`);
    assert.equal(t.hops[0].setCookies.length, 0, 'no state cookie issued on the custom host');
    assert.equal(t.hops[0].headers['cache-control'], 'no-store');
    assert.equal(t.loginHost, `${DEFAULT_HOST}:${server.port}`);
    assert.equal(t.grant.redirectUri, `${DEFAULT}/api/admin/auth`);
    assert.equal(t.oauthCookie.host, DEFAULT_HOST, 'state cookie lives where Google calls back');
    assert.equal(t.callback.location, `${DEFAULT}/admin`, 'no "Invalid login state"');
    assert.equal((await sessionOn(b, DEFAULT)).status, 200);
    assert.equal((await sessionOn(b, CUSTOM)).status, 401, 'admin session is host-only (default domain)');
  });

  test('A3 tampered state is rejected before any token exchange', async () => {
    const b = new Browser(server.port);
    const before = tokenCalls(server).length;
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server, { state: 'A'.repeat(43) });
    assert.equal(errorOf(t.callback), 'Invalid login state, please try again');
    assert.equal(tokenCalls(server).length, before, 'code never redeemed');
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_oauth'), undefined, 'state cookie burned on failure too');
  });

  test('A4 missing state parameter is rejected', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server, { state: null });
    assert.equal(errorOf(t.callback), 'Invalid login state, please try again');
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
  });

  test('A5 login CSRF: attacker-initiated callback in a victim browser (no state cookie) is rejected', async () => {
    const attacker = new Browser(server.port);
    const res = await attacker.get(`${DEFAULT}/api/admin/auth/login`);
    const grant = googleAuthorize(res.location, { clientId: server.clientId });
    const victim = new Browser(server.port);
    const before = tokenCalls(server).length;
    const cb = await victim.get(`${grant.redirectUri}?code=${grant.code}&state=${grant.state}`);
    assert.equal(errorOf(cb), 'Invalid login state, please try again');
    assert.equal(tokenCalls(server).length, before);
    assert.equal(victim.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
  });

  test('A6 replaying a completed callback is rejected (one-shot state)', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server);
    assert.equal(t.callback.location, `${DEFAULT}/admin`);
    const replay = await b.get(t.callbackUrl);
    assert.equal(errorOf(replay), 'Invalid login state, please try again');
  });

  test('A7 PKCE: a code bound to a different challenge fails at token exchange', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server, {
      challengeOverride: crypto.createHash('sha256').update('not-the-verifier').digest('base64url'),
    });
    assert.equal(errorOf(t.callback), 'Authentication failed');
    assert.equal(tokenCalls(server).at(-1).reason, 'pkce_mismatch');
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
  });

  test('A8 non-allowlisted host is bounced to BASE_URL, never used as redirect_uri', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${EVIL}/api/admin/auth/login`, server);
    assert.equal(t.hops[0].location, `${DEFAULT}/api/admin/auth/login?bounced=1`);
    assert.equal(t.grant.redirectUri, `${DEFAULT}/api/admin/auth`);
    assert.equal(b.cookie(EVIL_HOST, 'capella_oauth'), undefined);
    // loop guard: unknown host even after a bounce still yields the canonical redirect_uri
    const guarded = await b.get(`${EVIL}/api/admin/auth/login?bounced=1`);
    assert.equal(new URL(guarded.location).searchParams.get('redirect_uri'), `${DEFAULT}/api/admin/auth`);
  });

  test('A9 callback on a non-allowlisted host cannot mint a session there', async () => {
    const b = new Browser(server.port);
    const cb = await b.get(`${EVIL}/api/admin/auth?code=x&state=y`);
    assert.equal(cb.location.startsWith(`${DEFAULT}/admin/login`), true, 'errors go to the canonical origin');
    assert.equal(b.cookie(EVIL_HOST, 'capella_admin'), undefined);
  });

  test('A11 login redirects are not cacheable (shared CDN must not reuse state)', async () => {
    const b = new Browser(server.port);
    const bounce = await b.get(`${CUSTOM}/api/admin/auth/login`);
    assert.equal(bounce.headers['cache-control'], 'no-store');
    const toGoogle = await b.get(`${DEFAULT}/api/admin/auth/login`);
    assert.equal(toGoogle.headers['cache-control'], 'no-store');
  });

  test('A10 Google account outside the company domain is refused', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server, {
      user: { ...ADMIN, email: 'someone@gmail.com', hd: undefined },
    });
    assert.equal(errorOf(t.callback), 'Only authorised @capella-capital.com accounts are allowed');
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
  });
});

describe('Scenario B — ADMIN_AUTH_ORIGINS includes the custom domain', () => {
  let server; let DEFAULT; let CUSTOM; let EVIL;
  before(async () => {
    server = await startServer({ port: 3302, adminAuthOrigins: `https://${CUSTOM_HOST}` });
    DEFAULT = `http://${DEFAULT_HOST}:${server.port}`;
    CUSTOM = `https://${CUSTOM_HOST}`;
    EVIL = `https://${EVIL_HOST}`;
  });
  after(async () => server && server.stop());

  test('B1 custom domain completes login on itself', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${CUSTOM}/api/admin/auth/login`, server);
    assert.equal(t.hops.length, 1, 'no bounce');
    assert.equal(t.grant.redirectUri, `${CUSTOM}/api/admin/auth`);
    assert.equal(t.oauthCookie.host, CUSTOM_HOST, 'cookie host == redirect_uri host');
    assert.equal(t.callback.location, `${CUSTOM}/admin`);
    assert.equal(b.cookie(CUSTOM_HOST, 'capella_oauth'), undefined);
    assert.equal((await sessionOn(b, CUSTOM)).body.email, ADMIN.email);
    assert.equal((await sessionOn(b, DEFAULT)).status, 401, 'session is host-only (custom domain)');
    assert.deepEqual(tokenCalls(server).at(-1), { endpoint: 'token', ok: true, redirect_uri: `${CUSTOM}/api/admin/auth` });
  });

  test('B2 default domain still works unchanged', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${DEFAULT}/api/admin/auth/login`, server);
    assert.equal(t.grant.redirectUri, `${DEFAULT}/api/admin/auth`);
    assert.equal(t.callback.location, `${DEFAULT}/admin`);
    assert.equal((await sessionOn(b, DEFAULT)).status, 200);
  });

  test('B3 started on custom, callback delivered to default: rejected (no cross-host state)', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${CUSTOM}/api/admin/auth/login`, server, { callbackOrigin: DEFAULT });
    assert.equal(errorOf(t.callback), 'Invalid login state, please try again');
    assert.equal(b.cookie(DEFAULT_HOST, 'capella_admin'), undefined);
  });

  test('B4 non-allowlisted host is still bounced to BASE_URL', async () => {
    const b = new Browser(server.port);
    const t = await login(b, `${EVIL}/api/admin/auth/login`, server);
    assert.equal(t.hops[0].location, `${DEFAULT}/api/admin/auth/login?bounced=1`);
    assert.equal(t.grant.redirectUri, `${DEFAULT}/api/admin/auth`);
  });

  test('B5 lookalike hosts do not match the allowlist', async () => {
    for (const host of [`${CUSTOM_HOST}.evil.example.net`, `evil.${CUSTOM_HOST}`, `${CUSTOM_HOST}:8443`]) {
      const b = new Browser(server.port);
      const r = await b.get(`https://${host}/api/admin/auth/login`);
      assert.equal(r.location, `${DEFAULT}/api/admin/auth/login?bounced=1`, host);
    }
  });
});
