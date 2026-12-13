/**
 * In-memory fixed-window rate limiter (per process). Each key's window starts at its first request and lasts
 * `windowMs`; the `limit + 1`-th request in a window is refused with the seconds until the window ends.
 */
export type RateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export function createRateLimiter(options: { limit: number; windowMs: number; maxKeys?: number }) {
  const windows = new Map<string, { start: number; count: number }>();
  const maxKeys = options.maxKeys ?? 10_000;

  function prune(now: number) {
    for (const [key, w] of windows) if (now - w.start >= options.windowMs) windows.delete(key);
  }

  return {
    check(key: string, now: Date = new Date()): RateLimitResult {
      const t = now.getTime();
      let w = windows.get(key);
      if (!w || t - w.start >= options.windowMs) {
        if (!w && windows.size >= maxKeys) prune(t);
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count++;
      if (w.count <= options.limit) return { ok: true };
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + options.windowMs - t) / 1000)) };
    },
    reset() {
      windows.clear();
    },
  };
}

export const INGEST_REQUESTS_PER_MINUTE = 600;

/** Shared by both ingest endpoints, keyed by source id. */
export const ingestRateLimiter = createRateLimiter({ limit: INGEST_REQUESTS_PER_MINUTE, windowMs: 60_000 });
