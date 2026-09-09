/**
 * In-process fixed-window rate limiter.
 *
 * Note: state is per server instance. Behind multiple instances this throttles per
 * instance, which is still enough to blunt brute-force and flooding; a shared store
 * (Redis) would be required for exact global limits.
 */

type Bucket = { hits: number[]; expiresAt: number };

const buckets = new Map<string, Bucket>();
// Hard cap so a flood of distinct keys (e.g. guessed tokens) cannot exhaust memory.
const MAX_BUCKETS = 10_000;
let lastSweep = 0;

function sweep(now: number) {
  // Amortised cleanup: at most once per 60s, plus a forced sweep when over capacity.
  if (now - lastSweep < 60_000 && buckets.size < MAX_BUCKETS) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    if (bucket.expiresAt <= now) buckets.delete(key);
  }
  if (buckets.size >= MAX_BUCKETS) {
    // Still full of live buckets: drop the oldest insertions to bound memory.
    const overflow = buckets.size - Math.floor(MAX_BUCKETS / 2);
    let removed = 0;
    for (const key of buckets.keys()) {
      if (removed++ >= overflow) break;
      buckets.delete(key);
    }
  }
}

export function checkRateLimit(key: string, limit = 30, windowMs = 60_000) {
  const now = Date.now();
  sweep(now);

  const existing = buckets.get(key);
  const hits = (existing?.hits || []).filter((time) => now - time < windowMs);
  hits.push(now);
  buckets.set(key, { hits, expiresAt: now + windowMs });
  return hits.length <= limit;
}

/**
 * Best-effort client identifier for abuse throttling. Proxy headers are spoofable, so
 * this is only ever used to slow down abuse, never as an authorisation input.
 */
export function clientKey(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  return ip.slice(0, 64);
}
