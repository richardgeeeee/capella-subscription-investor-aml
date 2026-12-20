# Security remediation — 2026-12-17

Fixes for the six findings in the external penetration report (F179584, F179570,
F179621, F179620, F179571, F179585).

| Finding | Severity | Fix | Files |
| --- | --- | --- | --- |
| F179584 / F179570 — forgeable `capella_admin` cookie | Critical | Cookie is now an HMAC-SHA256 signed token with 12 h expiry, verified on every request; email must be a `@capella-capital.com` address (optional `ADMIN_EMAILS` allowlist). Signing key is the new `ADMIN_SESSION_SECRET`; missing/short key = admin login disabled (fail closed). `proxy.ts` additionally gates all `/api/admin/*` and `/admin/*`. `ADMIN_API_KEY` compared in constant time and must be ≥ 32 chars. | `lib/admin-token.ts`, `lib/admin-auth.ts`, `proxy.ts` |
| F179621 — filename command injection | Critical | All `execSync` shell strings replaced by `execFileSync('pdftoppm', [...])` (no shell). Stored extension comes from a fixed whitelist; admin upload now enforces MIME type and size like the investor upload. Display names drop non-alphanumeric extensions. | `lib/{payment,name,address}-verify.ts`, `lib/certify.ts`, `lib/security.ts`, `lib/file-naming.ts`, upload routes |
| F179620 — path traversal / arbitrary file read | Critical | `linkId` must be a UUID of an existing link; file name must be a single path component; resolved path must stay inside `drafts/<linkId>`. Applied to download, listing, generation, link deletion and Drive sync. | `app/api/admin/drafts/…`, `app/api/admin/generate-drafts`, `app/api/admin/links/[linkId]`, `lib/google-drive-sync.ts` |
| F179571 — email enumeration, OTP brute force | Medium | `/api/auth/resume` returns the same `{success:true}` for any email and never returns `linkId`; `resume-verify` resolves the link server-side. `/api/validate-token` returns only `{valid}`. OTP: 5 wrong guesses burn the code, max 5 codes/email/hour, per-IP rate limits on send/verify. Fixed expiry bug: ISO `expires_at` was compared lexically to SQLite `datetime('now')`, so codes stayed valid until end of the UTC day. | `app/api/auth/*`, `app/api/validate-token`, `lib/session.ts`, `db/index.ts`, `app/page.tsx` |
| F179585 — OAuth without state / PKCE | Medium | Login sets a random `state` + PKCE verifier in a 10-min httpOnly cookie; callback rejects missing/mismatched state and sends `code_verifier`. Google user must be `verified_email` with `hd=capella-capital.com`. | `app/api/admin/auth/*`, `lib/google-oauth.ts` |

## Required operator actions (code alone does not finish recovery)

1. **Set `ADMIN_SESSION_SECRET`** in Railway before/with deploy (`openssl rand -hex 32`). Without it nobody can log in to admin.
2. **Rotate every leaked secret** (all were read from `/proc/self/environ`):
   `SESSION_SECRET`, `ADMIN_API_KEY`, `LLM_API_KEY` (MiniMax), `VISION_API_KEY` (BigModel),
   `GAS_API_KEY` (+ redeploy the Apps Script web app so `GAS_WEB_APP_URL` changes),
   `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `SENDGRID_API_KEY`.
3. **Regenerate all investor link tokens** — every submit token was exposed via `/api/admin/links`.
4. **Review logs/usage** for Resend, SendGrid, MiniMax, BigModel, Google Apps Script since first exposure; check `data/uploads` for files with odd names and `link_events` for unexpected `file_uploaded` / link creation events.
5. **Assume `kyc.db` was readable** (RCE was demonstrated). Treat as a personal-data breach for legal/regulatory notification purposes.
6. `letter.capella-capital.com` (F179585, separate app, not in this repo) still needs its own OAuth `state` fix.
