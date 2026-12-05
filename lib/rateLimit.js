const buckets = new Map();
const MAX_BUCKETS = 500;

/**
 * In-memory per-IP sliding-window rate limiter with bounded memory.
 * Note: In serverless environments, this protects a single warm instance.
 */
export function checkRateLimit(ip, { windowMs = 60_000, maxRequests = 30 } = {}) {
  const key = ip || 'unknown';
  const now = Date.now();

  if (buckets.size > MAX_BUCKETS) {
    for (const [entryKey, timestamps] of buckets.entries()) {
      if (!timestamps.some((ts) => now - ts < windowMs)) {
        buckets.delete(entryKey);
      }
    }
  }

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
