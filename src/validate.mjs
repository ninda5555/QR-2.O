import net from 'node:net';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

export function sanitizeText(val, maxLen = 200) {
  return String(val ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function validatePhone(phone) {
  const clean = String(phone || '').replace(/[\s\-()]/g, '').trim();
  if (!/^\+?\d{7,15}$/.test(clean)) {
    throw new ValidationError('Please enter a valid phone number (7-15 digits).');
  }
  return clean;
}

export function validateOptionalEmail(email) {
  if (!email) return null;
  const clean = sanitizeText(email, 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new ValidationError('Please enter a valid email address.');
  }
  return clean;
}

export function validatePositiveNumber(val, name, { min = 0, max = 1_000_000 } = {}) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new ValidationError(`${name} must be a valid number between ${min} and ${max}.`);
  }
  return num;
}

function isPrivateIp(hostname) {
  if (!net.isIP(hostname)) return false;
  if (hostname === '127.0.0.1' || hostname === '::1') return true;
  if (hostname.startsWith('10.') || hostname.startsWith('192.168.') || hostname.startsWith('169.254.')) return true;
  const m = hostname.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (hostname.toLowerCase().startsWith('fc') || hostname.toLowerCase().startsWith('fd') || hostname.toLowerCase().startsWith('fe80')) return true;
  return false;
}

/**
 * SSRF protection for outbound automation webhook URLs.
 */
export function validateWebhookUrl(rawUrl) {
  const trimmed = sanitizeText(rawUrl, 500);
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError('Invalid webhook URL format.');
  }
  const allowLocal = process.env.ALLOW_LOCAL_WEBHOOKS === 'true' || process.env.NODE_ENV !== 'production';
  const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(allowLocal && parsed.protocol === 'http:' && isLocalHost)) {
    throw new ValidationError('Webhook URL must use HTTPS.');
  }
  if (!isLocalHost && (parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal') || isPrivateIp(parsed.hostname))) {
    throw new ValidationError('Webhook URL cannot target internal or private network addresses.');
  }
  return parsed.toString();
}

export function verifyCsrfOrigin(req) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  // Webhooks from Razorpay / Stripe use cryptographic signature verification instead of browser Origin
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.startsWith('/api/webhooks/')) return true;

  const host = req.headers.host;
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  // Non-browser API clients (e.g. curl/tests using Bearer token or JSON) must send X-Requested-With or Authorization
  return Boolean(req.headers.authorization || req.headers['x-requested-with']);
}
