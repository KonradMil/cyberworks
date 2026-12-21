/**
 * Reading another app's API (contract §3.2–3.4): `search`, `resolve`, `GET /{collection}/{id}` and "get many"
 * (`GET /{collection}?id=…&id=…`, the repeatable `id` filter). The caller supplies the token – normally one on behalf
 * of the person looking (§2 item 3) – and a way to get a fresh one after a 401 (retried once).
 * Free functions so an app with its own token handling can use them; `PortalClient` wraps them with its tokens.
 */
import { parseRef } from "../refs";
import { AppApiError } from "./errors";
import type { ObjectSummary, ResolveEntry } from "./types";

export const RESOLVE_MAX_REFS = 50;
export const SEARCH_MAX_LIMIT = 25;
export const GET_MANY_MAX_IDS = 100;

export interface AppApiCall {
  apiBase: string;
  /** Called once, and again with `fresh: true` after a 401. */
  token: (fresh: boolean) => Promise<string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Only http(s) links leave the server (a `javascript:` url from another app must never become an href). */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== "string" || !u) return null;
  const parsed = URL.parse(u);
  return parsed && (parsed.protocol === "https:" || parsed.protocol === "http:") ? parsed.toString() : null;
}

export function parseSummary(raw: unknown): ObjectSummary | null {
  if (!isRecord(raw) || typeof raw.ref !== "string" || typeof raw.title !== "string") return null;
  const p = parseRef(raw.ref);
  return {
    ref: raw.ref,
    type: typeof raw.type === "string" ? raw.type : p ? `${p.app}.${p.name}` : "",
    title: raw.title,
    subtitle: str(raw.subtitle),
    status: str(raw.status),
    url: safeUrl(raw.url),
    updatedAt: str(raw.updatedAt),
  };
}

async function request(call: AppApiCall, method: "GET" | "POST", path: string, query: URLSearchParams | null, init: { headers?: Record<string, string>; body?: string } = {}) {
  const fetchImpl = call.fetch ?? fetch;
  const url = `${call.apiBase.replace(/\/+$/, "")}${path}${query ? `?${query.toString()}` : ""}`;
  for (let attempt = 0; ; attempt++) {
    const token = await call.token(attempt > 0);
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(call.timeoutMs ?? 5_000);
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...init.headers },
        body: init.body,
        cache: "no-store",
        redirect: "error",
        signal: call.signal ? AbortSignal.any([timeout, call.signal]) : timeout,
      });
    } catch (e) {
      throw new AppApiError("unreachable", null, `${method} ${url}: request failed`, { cause: e });
    }
    if (res.status === 401 && attempt === 0) {
      await res.body?.cancel().catch(() => {});
      continue;
    }
    return { res, url, json: await res.json().catch(() => null) };
  }
}

async function get(call: AppApiCall, path: string, query: URLSearchParams | null): Promise<unknown> {
  const { res, url, json } = await request(call, "GET", path, query);
  if (res.ok) return json;
  const code = isRecord(json) && typeof json.error === "string" ? json.error : "";
  if (res.status === 403) throw new AppApiError(code === "no_access" ? "no_access" : "forbidden", 403, `${url}: 403 ${code}`);
  if (res.status === 404) throw new AppApiError("not_found", 404, `${url}: 404`);
  if (res.status === 429 || res.status >= 500) throw new AppApiError("unreachable", res.status, `${url}: ${res.status}`);
  throw new AppApiError("invalid_response", res.status, `${url}: ${res.status} ${code}`.trim());
}

/** `GET /search` – summaries the token may read; `q` cut to 100 characters, `limit` 1–25 (default 10). */
export async function searchApp(
  call: AppApiCall,
  q: string,
  opts: { types?: readonly string[]; limit?: number; /** The types' `searchFilters` (§3.4), e.g. `{ tableId }`. */ filters?: Record<string, string> } = {},
): Promise<ObjectSummary[]> {
  const query = new URLSearchParams({ q: q.slice(0, 100) });
  for (const t of opts.types ?? []) query.append("type", t);
  for (const [k, v] of Object.entries(opts.filters ?? {})) query.set(k, v);
  query.set("limit", String(Math.max(1, Math.min(SEARCH_MAX_LIMIT, opts.limit ?? 10))));
  const json = await get(call, "/search", query);
  if (!isRecord(json) || !Array.isArray(json.data)) throw new AppApiError("invalid_response", 200, "search: unexpected answer");
  return json.data.map(parseSummary).filter((s): s is ObjectSummary => s !== null);
}

/**
 * `GET /resolve` for any number of refs of one app (batches of 50, in parallel). Returns one entry per distinct ref;
 * an entry the app answered with an error (or left out) is `{ ref, error }`.
 */
export async function resolveRefs(call: AppApiCall, refs: readonly string[]): Promise<Map<string, ResolveEntry>> {
  const unique = [...new Set(refs)];
  const out = new Map<string, ResolveEntry>();
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += RESOLVE_MAX_REFS) batches.push(unique.slice(i, i + RESOLVE_MAX_REFS));
  await Promise.all(
    batches.map(async (batch) => {
      const query = new URLSearchParams();
      for (const r of batch) query.append("ref", r);
      const json = await get(call, "/resolve", query);
      if (!isRecord(json) || !Array.isArray(json.data)) throw new AppApiError("invalid_response", 200, "resolve: unexpected answer");
      for (const raw of json.data) {
        if (!isRecord(raw) || typeof raw.ref !== "string" || !batch.includes(raw.ref)) continue;
        if (typeof raw.error === "string") out.set(raw.ref, { ref: raw.ref, error: raw.error });
        else {
          const s = parseSummary(raw);
          if (s) out.set(raw.ref, s);
        }
      }
      for (const r of batch) if (!out.has(r)) out.set(r, { ref: r, error: "not_found" });
    }),
  );
  return out;
}

/** `GET /{collection}/{id}` → `data`, or null for 404. */
export async function getObject(call: AppApiCall, collection: string, id: string): Promise<Record<string, unknown> | null> {
  try {
    const json = await get(call, `/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`, null);
    if (!isRecord(json) || !isRecord(json.data)) throw new AppApiError("invalid_response", 200, "get: unexpected answer");
    return json.data;
  } catch (e) {
    if (AppApiError.is(e) && e.code === "not_found") return null;
    throw e;
  }
}

/**
 * "Get many" through the repeatable `id` filter (§3.2): only what the principal may see, in list order; chunks of
 * 100 ids (`maxValues` of the conventional `id` filter). Follows `nextCursor` within each chunk.
 */
export async function getMany(call: AppApiCall, collection: string, ids: readonly string[], chunk = GET_MANY_MAX_IDS): Promise<Record<string, unknown>[]> {
  const unique = [...new Set(ids)];
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < unique.length; i += chunk) {
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams();
      for (const id of unique.slice(i, i + chunk)) query.append("id", id);
      query.set("limit", "200");
      if (cursor) query.set("cursor", cursor);
      const json = await get(call, `/${encodeURIComponent(collection)}`, query);
      if (!isRecord(json) || !Array.isArray(json.data)) throw new AppApiError("invalid_response", 200, "list: unexpected answer");
      out.push(...json.data.filter(isRecord));
      cursor = typeof json.nextCursor === "string" ? json.nextCursor : null;
    } while (cursor);
  }
  return out;
}

/**
 * A filtered list (`GET /{collection}?…`, contract §3.2), following `nextCursor` until `max` objects (lists are ordered
 * by `updatedAt`, then `id`). A filter value that is an array is sent repeated (a `repeatable` filter).
 */
export async function listObjects(
  call: AppApiCall,
  collection: string,
  filters: Readonly<Record<string, string | readonly string[]>> = {},
  max = 200,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) for (const x of typeof v === "string" ? [v] : v) query.append(k, x);
    query.set("limit", String(Math.min(200, Math.max(1, max - out.length))));
    if (cursor) query.set("cursor", cursor);
    const json = await get(call, `/${encodeURIComponent(collection)}`, query);
    if (!isRecord(json) || !Array.isArray(json.data)) throw new AppApiError("invalid_response", 200, "list: unexpected answer");
    out.push(...json.data.filter(isRecord));
    cursor = typeof json.nextCursor === "string" ? json.nextCursor : null;
  } while (cursor && out.length < max);
  return out.slice(0, max);
}

export interface CallResult {
  status: number;
  /** Parsed JSON body (`{ data }` on 200, `{ error, message?, userMessage?, details? }` otherwise); null when not JSON. */
  body: unknown;
  /** `Idempotent-Replay: true` – the target answered from its idempotency store. */
  replayed: boolean;
  /** `Retry-After` of a 429 / 503, in ms. */
  retryAfterMs: number | null;
}

/** `POST /actions/{action}` with the given headers (Idempotency-Key, causation); 401 retried once with a fresh token. */
export async function postAction(call: AppApiCall, action: string, input: Record<string, unknown>, headers: Record<string, string>): Promise<CallResult> {
  const { res, json } = await request(call, "POST", `/actions/${encodeURIComponent(action)}`, null, {
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(input),
  });
  const ra = res.headers.get("retry-after");
  return {
    status: res.status,
    body: json,
    replayed: res.headers.get("Idempotent-Replay") === "true",
    retryAfterMs: ra && /^\d+$/.test(ra.trim()) ? Number(ra.trim()) * 1000 : null,
  };
}

/** The `userMessage` (else `message`) of a failed action answer – what a run log or assistant shows the person. */
export function failureText(body: unknown): string | null {
  if (!isRecord(body)) return null;
  return str(body.userMessage) ?? str(body.message) ?? str(body.error);
}
