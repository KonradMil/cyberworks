/**
 * Request plumbing for route handlers (no framework imports): the client address behind the trusted proxy chain and
 * body reading with a hard byte cap. One copy for every app, so the rules below are not re-implemented per repo.
 */

/** Longest address kept (IPv6 with a zone id fits; anything longer is junk and is cut). */
const MAX_IP_LENGTH = 64;

/**
 * Number of reverse proxies in front of the app: `TRUSTED_PROXY_HOPS` (default 1, e.g. the Railway edge). Garbage or
 * values below 1 mean 1.
 */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  return Math.max(1, Number.parseInt(env.TRUSTED_PROXY_HOPS ?? "1", 10) || 1);
}

/**
 * Client address for rate limits, logs and evidence, or null. Every proxy APPENDS the address it received the request
 * from to `X-Forwarded-For`, so only the right-most entries written by our own proxies are trustworthy: with N trusted
 * proxies the client is the Nth entry from the RIGHT. Everything to its left is whatever the client chose to send –
 * never take the left-most entry. Falls back to `X-Real-IP`. Accepts `Headers` and Next's `headers()`.
 */
export function clientIpFrom(headers: Pick<Headers, "get">, env: Record<string, string | undefined> = process.env): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    const pick = parts[Math.max(0, parts.length - trustedProxyHops(env))];
    if (pick) return pick.slice(0, MAX_IP_LENGTH);
  }
  return headers.get("x-real-ip")?.trim().slice(0, MAX_IP_LENGTH) || null;
}

/** `clientIpFrom` over a request; `"unknown"` when no address is known (one shared limiter bucket). */
export function clientIp(req: Request, env: Record<string, string | undefined> = process.env): string {
  return clientIpFrom(req.headers, env) ?? "unknown";
}

/**
 * Reads the whole body, but never more than `maxBytes`: a declared `Content-Length` above the cap is refused without
 * reading, and the stream is cancelled as soon as the bytes read exceed the cap (a chunked request has no
 * `Content-Length`, so checking the header alone is not enough). Returns null when the body is too large.
 * Use instead of `req.text()` / `req.arrayBuffer()` / `req.formData()` on any route open to the internet.
 */
export async function readBodyCapped(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** `readBodyCapped` decoded as UTF-8 (invalid sequences become U+FFFD); null when too large. */
export async function readTextCapped(req: Request, maxBytes: number): Promise<string | null> {
  const body = await readBodyCapped(req, maxBytes);
  return body === null ? null : new TextDecoder().decode(body);
}

/**
 * `multipart/form-data` or urlencoded form with a byte cap: the body is read with `readBodyCapped` first, then parsed.
 * Null when too large; throws (like `Request.formData()`) when the body is not a valid form.
 */
export async function readFormDataCapped(req: Request, maxBytes: number): Promise<FormData | null> {
  const body = await readBodyCapped(req, maxBytes);
  if (body === null) return null;
  const contentType = req.headers.get("content-type") ?? "";
  return new Response(body as BodyInit, { headers: { "content-type": contentType } }).formData();
}
