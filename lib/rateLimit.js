const buckets = new Map();

/**
 * Simple in-memory per-IP sliding-window rate limiter.
 * Note: In serverless environments, this protects a single warm instance.
 */
export function checkRateLimit(ip, { windowMs = 60_000, maxRequests = 30 } = {}) {
  const key = ip || 'unknown';
  const now = Date.now();
  const timestamps = buckets.get(key) || [];
  const recent = timestamps.filter((ts) => now - ts < windowMs);

  if (recent.length >= maxRequests) {
    buckets.set(key, recent);
    return { allowed: false, remaining: 0 };
  }

  recent.push(now);
  buckets.set(key, recent);
  return { allowed: true, remaining: maxRequests - recent.length };
}

export function clearRateLimits() {
  buckets.clear();
}
