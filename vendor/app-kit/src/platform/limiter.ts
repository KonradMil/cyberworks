/**
 * Rate limiting of the platform API (contract §3.6: `429 rate_limited` + `Retry-After`), per company and client.
 * The kit only needs this interface; apps running more than one instance plug in a shared (Postgres) counter.
 */
export interface RateLimitHit {
  allowed: boolean;
  /** Seconds until a request is allowed again (answered as `Retry-After`, at least 1). */
  retryAfterSec: number;
}

/** Async so a database-backed limiter fits; the in-memory one resolves at once. */
export type PlatformLimiter = (key: string) => Promise<RateLimitHit> | RateLimitHit;

/** The contract's default: 600 requests per minute per (organization, client). */
export const DEFAULT_RATE_LIMIT = { limit: 600, windowMs: 60_000 } as const;

/** Fixed-window in-memory limiter (one process). Expired windows are pruned as keys accumulate. */
export function createMemoryRateLimiter(opts: { limit: number; windowMs: number; now?: () => number } = DEFAULT_RATE_LIMIT): PlatformLimiter {
  const now = opts.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  return (key) => {
    const t = now();
    if (windows.size > 10_000) for (const [k, w] of windows) if (t - w.start >= opts.windowMs) windows.delete(k);
    let w = windows.get(key);
    if (!w || t - w.start >= opts.windowMs) {
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    w.count += 1;
    if (w.count <= opts.limit) return { allowed: true, retryAfterSec: 0 };
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((w.start + opts.windowMs - t) / 1000)) };
  };
}

/** Never limits (tests). */
export const unlimited: PlatformLimiter = () => ({ allowed: true, retryAfterSec: 0 });
