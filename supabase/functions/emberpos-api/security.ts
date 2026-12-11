import bcrypt from 'npm:bcryptjs@2.4.3';
import type postgres from 'npm:postgres@3.4.5';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_PASSWORD_BYTES = 72;

export function sanitizeText(val: unknown, maxLen = 200): string {
  return String(val ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function validatePhone(phone: unknown): string {
  const clean = String(phone || '').replace(/[\s\-()]/g, '').trim();
  if (!/^\+?\d{7,15}$/.test(clean)) {
    throw new HttpError(400, 'Please enter a valid phone number (7-15 digits).');
  }
  return clean;
}

export function validateOptionalEmail(email: unknown): string | null {
  if (!email) return null;
  const clean = sanitizeText(email, 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new HttpError(400, 'Please enter a valid email address.');
  }
  return clean;
}

export function validatePositiveNumber(val: unknown, name: string, { min = 0, max = 1_000_000 } = {}): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new HttpError(400, `${name} must be a valid number between ${min} and ${max}.`);
  }
  return num;
}

function isPrivateIp(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
  if (h.startsWith('10.') || h.startsWith('192.168.') || h.startsWith('169.254.')) return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

export function validateWebhookUrl(rawUrl: unknown): string {
  const trimmed = sanitizeText(rawUrl, 500);
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, 'Invalid webhook URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Webhook URL must use HTTPS.');
  }
  if (parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal') || parsed.hostname === 'localhost' || isPrivateIp(parsed.hostname)) {
    throw new HttpError(400, 'Webhook URL cannot target internal or private network addresses.');
  }
  return parsed.toString();
}

export function validateOptionalPublicUrl(rawUrl: unknown): string {
  const clean = sanitizeText(rawUrl || '', 300);
  if (!clean) return '';
  let u: URL;
  try {
    u = new URL(clean);
  } catch {
    throw new HttpError(400, 'Public Website URL must be a valid URL like https://menu.yourrestaurant.com');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new HttpError(400, 'Public Website URL must start with https:// or http://');
  }
  return `${u.protocol}//${u.host}`;
}

export function maskPhone(phone: string): string {
  const s = String(phone || '');
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(2, s.length - 4))}${s.slice(-4)}`;
}

export function hashPin(pin: string): string {
  const s = String(pin ?? '');
  if (s.length === 0 || enc.encode(s).length > MAX_PASSWORD_BYTES) {
    throw new HttpError(400, 'PIN must be between 4 and 72 bytes.');
  }
  return bcrypt.hashSync(s, 12);
}

export function verifyPin(pin: unknown, storedHash: string): boolean {
  if (!storedHash || (typeof pin !== 'string' && typeof pin !== 'number')) return false;
  const s = String(pin);
  if (s.length === 0 || enc.encode(s).length > MAX_PASSWORD_BYTES) return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compareSync(s, storedHash);
  }
  return false;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return toHex(new Uint8Array(hash));
}

export async function hmacSha256(secret: string, message: string, format: 'hex' | 'base64url' = 'base64url'): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  return format === 'hex' ? toHex(sig) : toBase64Url(sig);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

export interface SecretBundle {
  sessionSecret: string;
  encKeyBytes: Uint8Array;
  encCryptoKey: CryptoKey;
  ephemeralSimSecret: string;
}

const ephemeralSimSecret = toHex(crypto.getRandomValues(new Uint8Array(32)));
let cachedSecrets: SecretBundle | null = null;

export async function loadSecrets(sql: ReturnType<typeof postgres>): Promise<SecretBundle> {
  if (cachedSecrets) return cachedSecrets;
  const envSess = Deno.env.get('RMS_SESSION_SECRET') || '';
  const envEnc = Deno.env.get('RMS_DATA_ENCRYPTION_KEY') || '';

  let sessionSecret = envSess.length >= 16 && !envSess.startsWith('replace-with-') ? envSess : '';
  let encRaw = envEnc.length >= 16 && !envEnc.startsWith('replace-with-') ? envEnc : '';

  if (!sessionSecret || !encRaw) {
    const rows = await sql<{ key_name: string; key_value: string }[]>`
      SELECT key_name, key_value FROM internal_secrets.keystore
      WHERE key_name IN ('session_secret', 'data_encryption_key')
    `;
    for (const r of rows) {
      if (r.key_name === 'session_secret' && !sessionSecret) sessionSecret = r.key_value;
      if (r.key_name === 'data_encryption_key' && !encRaw) encRaw = r.key_value;
    }
  }

  if (!sessionSecret) sessionSecret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  if (!encRaw) encRaw = toHex(crypto.getRandomValues(new Uint8Array(32)));

  const encDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(encRaw)));
  const encCryptoKey = await crypto.subtle.importKey('raw', encDigest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

  cachedSecrets = { sessionSecret, encKeyBytes: encDigest, encCryptoKey, ephemeralSimSecret };
  return cachedSecrets;
}

export async function encryptPii(plaintext: string | null | undefined, secrets: SecretBundle): Promise<string> {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const combined = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secrets.encCryptoKey, enc.encode(String(plaintext))));
  const ct = combined.slice(0, combined.length - 16);
  const tag = combined.slice(combined.length - 16);
  return `enc:v1:${toBase64Url(iv)}:${toBase64Url(tag)}:${toBase64Url(ct)}`;
}

export async function decryptPii(ciphertext: string | null | undefined, secrets: SecretBundle): Promise<string> {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  if (!ciphertext.startsWith('enc:v1:')) return ciphertext;
  const parts = ciphertext.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = fromBase64Url(parts[2]);
    const tag = fromBase64Url(parts[3]);
    const ct = fromBase64Url(parts[4]);
    const combined = new Uint8Array(ct.length + tag.length);
    combined.set(ct, 0);
    combined.set(tag, ct.length);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, secrets.encCryptoKey, combined);
    return dec.decode(plain);
  } catch {
    return '';
  }
}

export async function blindIndex(value: string, secrets: SecretBundle): Promise<string> {
  if (!value) return '';
  const key = await crypto.subtle.importKey('raw', secrets.encKeyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(value.trim().toLowerCase())));
  return toHex(sig);
}

const ACCESS_TTL_MS = 15 * 60 * 1000;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthUser {
  jti: string;
  staffId: string;
  roleKey: string;
  fullName: string;
  exp: number;
}

export async function createSessionToken(staffRow: { id: string; role_key: string; full_name: string }, secrets: SecretBundle): Promise<string> {
  const payload: AuthUser = {
    jti: crypto.randomUUID(),
    staffId: staffRow.id,
    roleKey: staffRow.role_key,
    fullName: staffRow.full_name,
    exp: Date.now() + ACCESS_TTL_MS,
  };
  const encoded = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await hmacSha256(secrets.sessionSecret, encoded, 'base64url');
  return `${encoded}.${sig}`;
}

export async function verifySessionToken(token: string, secrets: SecretBundle): Promise<AuthUser | null> {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encoded, sig] = parts;
  const expected = await hmacSha256(secrets.sessionSecret, encoded, 'base64url');
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const data = JSON.parse(dec.decode(fromBase64Url(encoded))) as AuthUser;
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export async function createRefreshTokenRecord(sql: ReturnType<typeof postgres>, staffId: string): Promise<string> {
  const rawToken = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS).toISOString();
  await sql`
    INSERT INTO public.refresh_tokens (staff_id, token_hash, expires_at)
    VALUES (${staffId}, ${tokenHash}, ${expiresAt})
  `;
  return rawToken;
}

export async function rotateRefreshToken(sql: ReturnType<typeof postgres>, rawToken: string, secrets: SecretBundle) {
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const rows = await sql<any[]>`
    SELECT rt.*, s.id AS s_id, s.full_name, s.is_active, r.role_key, r.display_name AS role_name
    FROM public.refresh_tokens rt
    JOIN public.staff s ON s.id = rt.staff_id
    JOIN public.user_roles r ON r.id = s.role_id
    WHERE rt.token_hash = ${tokenHash}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row || !row.is_active) return null;
  if (row.revoked_at) {
    // Reuse detection: revoke all active sessions for this user
    await sql`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE staff_id = ${row.staff_id} AND revoked_at IS NULL`;
    return null;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await sql`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE id = ${row.id}`;
    return null;
  }

  const newRefresh = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const newHash = await sha256Hex(newRefresh);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS).toISOString();

  await sql.begin(async (tx) => {
    await tx`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE id = ${row.id}`;
    await tx`INSERT INTO public.refresh_tokens (staff_id, token_hash, expires_at) VALUES (${row.staff_id}, ${newHash}, ${expiresAt})`;
  });

  const staff = { id: row.s_id, full_name: row.full_name, role_key: row.role_key, role_name: row.role_name };
  const accessToken = await createSessionToken(staff, secrets);
  return { accessToken, refreshToken: newRefresh, staff };
}

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export async function parseAuthUser(req: Request, secrets: SecretBundle): Promise<AuthUser | null> {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (parseCookies(req).rms_token || '');
  return await verifySessionToken(token, secrets);
}

export function hasRole(user: AuthUser | null, allowed: string[]): boolean {
  if (!user) return false;
  if (user.roleKey === 'admin') return true;
  return allowed.includes(user.roleKey);
}

export function isAllowedCsrfHost(candidateHost: string, reqHost: string, extraHosts: string[] = []): boolean {
  const ch = candidateHost.toLowerCase();
  const rh = reqHost.toLowerCase();
  if (ch === rh) return true;
  if (ch === 'emberpos-atelier.netlify.app' || ch.endsWith('--emberpos-atelier.netlify.app')) return true;
  for (const eh of extraHosts) {
    if (eh && ch === eh.toLowerCase()) return true;
  }
  return false;
}

export function verifyCsrfOrigin(req: Request, pathname: string, extraAllowedHosts: string[] = []): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (pathname.startsWith('/api/webhooks/')) return true;

  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  if (origin) {
    try { return isAllowedCsrfHost(new URL(origin).host, host, extraAllowedHosts); } catch { return false; }
  }
  if (referer) {
    try { return isAllowedCsrfHost(new URL(referer).host, host, extraAllowedHosts); } catch { return false; }
  }
  return Boolean(req.headers.get('authorization') || req.headers.get('x-requested-with'));
}

export async function checkDistributedRateLimit(
  sql: ReturnType<typeof postgres>,
  bucketKey: string,
  windowMs: number,
  maxRequests: number,
  message: string
): Promise<{ allowed: boolean; retryAfterSec?: number; message?: string }> {
  const now = Date.now();
  const cutoff = now - windowMs;
  const rows = await sql<{ hits: number[] }[]>`SELECT hits FROM public.rate_limit_buckets WHERE bucket_key = ${bucketKey} LIMIT 1`;
  const prev = (Array.isArray(rows[0]?.hits) ? rows[0].hits : []).filter((ts) => ts > cutoff);

  if (prev.length >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec, message };
  }

  prev.push(now);
  await sql`
    INSERT INTO public.rate_limit_buckets (bucket_key, hits, updated_at)
    VALUES (${bucketKey}, ${JSON.stringify(prev)}::jsonb, NOW())
    ON CONFLICT (bucket_key)
    DO UPDATE SET hits = EXCLUDED.hits, updated_at = NOW()
  `;
  return { allowed: true };
}
