/** Client IP + user agent of the current request (rate limiting, audit log, session list). */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/**
 * Client IP from `X-Forwarded-For`.
 *
 * Next.js does NOT append the TCP peer to X-Forwarded-For; it only sets the header to the peer address when the
 * request has none (`req.headers['x-forwarded-for'] ??= socket.remoteAddress` in next/dist/server/base-server.js).
 * App Router code has no other access to the socket address. Therefore:
 * - behind N trusted reverse proxies that each APPEND the address they saw (`TRUSTED_PROXY_HOPS=N`), the client
 *   is the entry the outermost proxy appended: index `length - N`;
 * - with no proxy (`TRUSTED_PROXY_HOPS=0`, local dev), the header is whatever the client sent, or the peer when it
 *   sent none – spoofable. Production must run behind a proxy (see README). Per-account limits (keyed by e-mail /
 *   user id) do not depend on the IP and still hold.
 * Entries to the left of the trusted ones are client-controlled and never used. There is no `X-Real-IP` fallback: a
 * missing or empty list (e.g. `X-Forwarded-For: ,`) means the request did not come through our proxy chain, so
 * `X-Real-IP` would be whatever the client sent.
 */
export function clientIpFromForwardedFor(xff: string | null, trustedHops = 0): string | null {
  if (!xff) return null;
  const parts = xff
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const idx = Math.max(0, parts.length - Math.max(1, trustedHops));
  return parts[idx]!.slice(0, 64);
}

let warned = false;

export function trustedProxyHops(): number {
  if (!warned && process.env.NODE_ENV === "production" && !process.env.TRUSTED_PROXY_HOPS) {
    warned = true;
    console.warn("[security] TRUSTED_PROXY_HOPS is not set: client IPs (rate limits, audit log) can be spoofed via X-Forwarded-For.");
  }
  const n = Number(process.env.TRUSTED_PROXY_HOPS ?? "0");
  return Number.isInteger(n) && n >= 0 && n < 10 ? n : 0;
}

export function requestMetaFromHeaders(h: Headers): RequestMeta {
  return {
    ip: clientIpFromForwardedFor(h.get("x-forwarded-for"), trustedProxyHops()),
    userAgent: h.get("user-agent")?.slice(0, 500) ?? null,
  };
}
