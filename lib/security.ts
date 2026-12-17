import path from 'path';

/** Strict UUID (v1-v8) check for ids that end up in filesystem paths. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Extensions we are willing to store. SECURITY (F179621): the stored file name
 * used to reuse the client-supplied extension verbatim, e.g. `.pdf$(sleep 6)`,
 * which then reached a shell. Only these fixed values can ever be written.
 */
const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-excel': '.xls',
};
const ALLOWED_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt']);

/** Returns a safe extension (from a fixed whitelist) or null if unacceptable. */
export function safeExtension(fileName: string, mimeType?: string): string | null {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ALLOWED_EXTS.has(ext)) return ext;
  if (mimeType && MIME_TO_EXT[mimeType]) return MIME_TO_EXT[mimeType];
  return null;
}

/**
 * Join `segments` under `baseDir` and guarantee the result stays inside it.
 * SECURITY (F179620): blocks `../` traversal (incl. URL-encoded) out of the base.
 */
export function resolveInside(baseDir: string, ...segments: string[]): string | null {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, ...segments);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

/** A single path component: no separators, no `..`, no NUL. */
export function isSafeFileName(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && !/[\\/\0]/.test(name) && path.basename(name) === name;
}

export function getDraftsDir(): string {
  const dataDir = process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : './data';
  return path.join(dataDir, 'drafts');
}

/** Directory for a link's drafts, or null if linkId is not a UUID. */
export function getDraftDirForLink(linkId: string): string | null {
  if (!isUuid(linkId)) return null;
  return resolveInside(getDraftsDir(), linkId);
}

// ---------------------------------------------------------------------------
// In-memory fixed-window rate limiter (single Railway instance).
// ---------------------------------------------------------------------------
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  }
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count += 1;
  return b.count <= limit;
}

export function clientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return request.headers.get('x-real-ip') || 'unknown';
}
