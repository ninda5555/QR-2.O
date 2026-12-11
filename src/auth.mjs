import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACCESS_TTL_MS = 15 * 60 * 1000; // 15 minutes max per security checklist
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

let _sessionSecret = null;
function getSessionSecret() {
  if (_sessionSecret) return _sessionSecret;
  const fromEnv = process.env.RMS_SESSION_SECRET;
  if (fromEnv && fromEnv.length >= 16 && !fromEnv.startsWith('replace-with-') && !fromEnv.startsWith('change-this-')) {
    _sessionSecret = fromEnv;
    return _sessionSecret;
  }
  const keyDir = path.join(ROOT_DIR, 'data');
  const keyPath = path.join(keyDir, '.session.key');
  fs.mkdirSync(keyDir, { recursive: true });
  if (fs.existsSync(keyPath)) {
    _sessionSecret = fs.readFileSync(keyPath, 'utf8').trim();
    return _sessionSecret;
  }
  _sessionSecret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyPath, _sessionSecret, { mode: 0o600 });
  return _sessionSecret;
}

export function createSessionToken(staffRow) {
  const payload = {
    jti: crypto.randomUUID(),
    staffId: staffRow.id,
    roleKey: staffRow.role_key,
    fullName: staffRow.full_name,
    exp: Date.now() + ACCESS_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function createRefreshTokenRecord(db, staffId) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS).toISOString();
  db.prepare(`
    INSERT INTO refresh_tokens (id, staff_id, token_hash, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(id, staffId, tokenHash, expiresAt);
  return rawToken;
}

export function rotateRefreshToken(db, rawToken) {
  if (!rawToken) return null;
  const tokenHash = crypto.createHash('sha256').update(String(rawToken)).digest('hex');
  const row = db.prepare(`
    SELECT rt.*, s.id AS s_id, s.full_name, s.is_active, r.role_key, r.display_name AS role_name
    FROM refresh_tokens rt
    JOIN staff s ON s.id = rt.staff_id
    JOIN user_roles r ON r.id = s.role_id
    WHERE rt.token_hash = ?
  `).get(tokenHash);

  if (!row || !row.is_active) return null;
  if (row.revoked_at) {
    // Reuse detection: revoke all active refresh tokens for this staff member
    db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE staff_id = ? AND revoked_at IS NULL`).run(row.staff_id);
    return null;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE id = ?`).run(row.id);
    return null;
  }

  let newRefresh;
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE id = ?`).run(row.id);
    newRefresh = createRefreshTokenRecord(db, row.staff_id);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const staff = { id: row.s_id, full_name: row.full_name, role_key: row.role_key, role_name: row.role_name };
  const accessToken = createSessionToken(staff);
  return { accessToken, refreshToken: newRefresh, staff };
}

export function revokeRefreshToken(db, rawToken) {
  if (!rawToken) return;
  const tokenHash = crypto.createHash('sha256').update(String(rawToken)).digest('hex');
  db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE token_hash = ? AND revoked_at IS NULL`).run(tokenHash);
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function parseAuthUser(req) {
  const authHeader = req.headers.authorization || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    token = parseCookies(req).rms_token || '';
  }
  return verifySessionToken(token);
}

export function hasRole(user, allowedRoles) {
  if (!user) return false;
  if (user.roleKey === 'admin') return true;
  return allowedRoles.includes(user.roleKey);
}
