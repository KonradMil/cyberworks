/** Shared plumbing of the ingest route handlers: auth, rate limit, capped body reading, JSON errors. */
import { authenticateKey, type Source } from "@/server/sources/service";
import { ingestRateLimiter } from "./rate-limit";

export const MAX_BODY_BYTES = 1024 * 1024;

export type IngestError = "unauthorized" | "invalid_batch" | "payload_too_large" | "rate_limited";

const STATUS: Record<IngestError, number> = {
  unauthorized: 401,
  invalid_batch: 400,
  payload_too_large: 413,
  rate_limited: 429,
};

export function errorResponse(error: IngestError, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status: STATUS[error], headers: { "cache-control": "no-store", ...headers } });
}

/** Authenticates and rate-limits; returns the source or the error response to send. */
export async function admit(request: Request, now: Date): Promise<{ source: Source } | { response: Response }> {
  const source = await authenticateKey(request.headers.get("authorization"), now);
  if (!source) return { response: errorResponse("unauthorized") };
  const limit = ingestRateLimiter.check(source.id, now);
  if (!limit.ok) return { response: errorResponse("rate_limited", { "retry-after": String(limit.retryAfterSeconds) }) };
  return { source };
}

/**
 * Reads and parses the JSON body, refusing more than {@link MAX_BODY_BYTES} by the declared Content-Length and by
 * the bytes actually read (the header is not trusted). Invalid JSON → `invalid_batch`.
 */
export async function readJsonBody(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; error: "payload_too_large" | "invalid_batch" }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, error: "payload_too_large" };
  if (!request.body) return { ok: false, error: "invalid_batch" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, error: "payload_too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, error: "invalid_batch" };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown };
  } catch {
    return { ok: false, error: "invalid_batch" };
  }
}
