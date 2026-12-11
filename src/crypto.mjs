import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Derive a 32-byte AES-256 key from RMS_DATA_ENCRYPTION_KEY env var.
 * In local dev without env set, persists an ephemeral/local machine key under data/.enc.key
 * (mode 0600, gitignored) so encrypted rows stay readable across restarts without hardcoding secrets.
 */
function isUsableSecret(val) {
  if (!val || typeof val !== 'string' || val.length < 16) return false;
  return !val.startsWith('replace-with-') && !val.startsWith('change-this-');
}

function loadKeyMaterial(envName, fallbackFileName) {
  const fromEnv = process.env[envName];
  if (isUsableSecret(fromEnv)) {
    return crypto.createHash('sha256').update(fromEnv, 'utf8').digest();
  }
  const keyDir = path.join(ROOT_DIR, 'data');
  const keyPath = path.join(keyDir, fallbackFileName);
  fs.mkdirSync(keyDir, { recursive: true });
  if (fs.existsSync(keyPath)) {
    return Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

let _encKey = null;
function getEncKey() {
  if (!_encKey) {
    _encKey = loadKeyMaterial('RMS_DATA_ENCRYPTION_KEY', '.enc.key');
  }
  return _encKey;
}

export function encryptPii(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

export function decryptPii(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  if (!ciphertext.startsWith('enc:v1:')) return ciphertext; // backward-compatible legacy row
  const parts = ciphertext.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const data = Buffer.from(parts[4], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function blindIndex(value) {
  if (!value) return '';
  return crypto.createHmac('sha256', getEncKey()).update(String(value).trim().toLowerCase()).digest('hex');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(2, s.length - 4))}${s.slice(-4)}`;
}
