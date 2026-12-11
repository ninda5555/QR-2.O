export function createRateLimiter({ windowMs, maxRequests, message = 'Too many requests. Please try again later.' }) {
  const buckets = new Map();

  // Periodic cleanup to avoid unbounded memory growth
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter(ts => ts > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
  }, Math.max(30_000, windowMs));
  timer.unref();

  return function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = (buckets.get(key) || []).filter(ts => ts > cutoff);
    if (prev.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec, message };
    }
    prev.push(now);
    buckets.set(key, prev);
    return { allowed: true, remaining: maxRequests - prev.length };
  };
}
