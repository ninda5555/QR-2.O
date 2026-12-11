import type { Config, Context } from '@netlify/functions';

const DEFAULT_UPSTREAM = 'https://yqlwyucduziscffoqnwd.supabase.co/functions/v1/emberpos-api';

export default async (req: Request, context: Context): Promise<Response> => {
  const upstreamBase = (Netlify.env.get('EMBERPOS_API_URL') || DEFAULT_UPSTREAM).replace(/\/+$/, '');
  const url = new URL(req.url);
  const targetUrl = `${upstreamBase}${url.pathname}${url.search}`;

  // Enforce strict first-party CSRF Origin/Referer check on mutating routes (except signed webhooks)
  const method = req.method.toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !url.pathname.startsWith('/api/webhooks/')) {
    const reqHost = (req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host).toLowerCase();
    const origin = req.headers.get('origin');
    const referer = req.headers.get('referer');
    let csrfOk = false;
    if (origin) {
      try { csrfOk = new URL(origin).host.toLowerCase() === reqHost; } catch { csrfOk = false; }
    } else if (referer) {
      try { csrfOk = new URL(referer).host.toLowerCase() === reqHost; } catch { csrfOk = false; }
    } else {
      csrfOk = Boolean(req.headers.get('authorization') || req.headers.get('x-requested-with'));
    }
    if (!csrfOk) {
      return new Response(JSON.stringify({ error: 'CSRF validation failed.' }), {
        status: 403,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
  }

  const fwdHeaders = new Headers();
  for (const name of [
    'content-type',
    'cookie',
    'authorization',
    'x-requested-with',
    'x-order-token',
    'x-razorpay-signature',
    'stripe-signature',
    'origin',
    'referer',
    'accept',
  ]) {
    const v = req.headers.get(name);
    if (v) fwdHeaders.set(name, v);
  }
  fwdHeaders.set('x-forwarded-host', url.host);
  fwdHeaders.set('x-forwarded-proto', url.protocol.replace(':', '') || 'https');
  if (context.ip) fwdHeaders.set('x-nf-client-connection-ip', context.ip);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await req.arrayBuffer() : undefined;

  const upstreamRes = await fetch(targetUrl, {
    method: req.method,
    headers: fwdHeaders,
    body,
  });

  const outHeaders = new Headers();
  for (const name of ['content-type', 'content-disposition', 'retry-after', 'x-backup-sha256', 'cache-control']) {
    const v = upstreamRes.headers.get(name);
    if (v) outHeaders.set(name, v);
  }
  if (!outHeaders.has('cache-control')) outHeaders.set('cache-control', 'no-store');
  outHeaders.set('strict-transport-security', 'max-age=31536000; includeSubDomains; preload');
  outHeaders.set('x-content-type-options', 'nosniff');
  outHeaders.set('x-frame-options', 'DENY');
  outHeaders.set('referrer-policy', 'strict-origin-when-cross-origin');

  const setCookies = typeof upstreamRes.headers.getSetCookie === 'function'
    ? upstreamRes.headers.getSetCookie()
    : [];
  const firstPartyCookies = (setCookies.length > 0 ? setCookies : [upstreamRes.headers.get('set-cookie') || ''])
    .filter((sc) => /^(rms_token|rms_refresh|rms_guest_token)=/i.test(sc.trim()));
  for (const sc of firstPartyCookies) outHeaders.append('Set-Cookie', sc);

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });
};

export const config: Config = {
  path: '/api/*',
};
