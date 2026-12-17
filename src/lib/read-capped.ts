/**
 * Capped body reads for route handlers: `readBodyCapped` / `readTextCapped` copied from `src/platform/request.ts` of
 * @mikroapps/app-kit 0.5.0 (this app is not a kit app). Keep them identical to the kit's; change the kit first. The
 * client address stays in `src/server/security/request-meta.ts` (right-most trusted entry, no `X-Real-IP` fallback).
 */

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

