/**
 * Reading another app's objects for panels (contract §3.2, §3.3) with a token on behalf of the person looking.
 * Nothing is cached: another app's data never outlives the request, let alone crosses people.
 *
 * The filtered, capped list the panel editor needs is the portal client's `listObjects` (app-api.ts); errors are
 * `AppApiError` like the portal client's.
 */
import { getMany as listByIds, getObject as getOne, listObjects, type AppApiCall } from "../portal/app-api";

/** Parallel object GETs per app, when the resource has no "get many" list filter. */
export const GET_CONCURRENCY = 6;
/** Ids per "get many" list call (the app's `maxValues` caps it further). */
export const GET_MANY_MAX = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** `GET /{collection}/{id}` → the object, or null when it does not exist for this person (404) or the id is malformed. */
export async function getObject(call: AppApiCall, collection: string, id: string): Promise<Record<string, unknown> | null> {
  return ID_RE.test(id) ? getOne(call, collection, id) : null;
}

/**
 * Many objects by id: with a repeatable `id` list filter (contract §3.2 "get many", `idMax` = its `maxValues`) one list
 * call per batch, otherwise one `GET /{collection}/{id}` per object (`GET_CONCURRENCY` at a time). An id the person
 * may not see maps to null; a failure of any request fails the whole call.
 */
export async function getMany(call: AppApiCall, collection: string, ids: readonly string[], idMax: number | null): Promise<Map<string, Record<string, unknown> | null>> {
  const unique = [...new Set(ids)].filter((id) => ID_RE.test(id));
  const out = new Map<string, Record<string, unknown> | null>(unique.map((id) => [id, null]));
  if (idMax) {
    for (const obj of await listByIds(call, collection, unique, Math.min(idMax, GET_MANY_MAX))) {
      if (typeof obj.id === "string" && out.has(obj.id)) out.set(obj.id, obj);
    }
    return out;
  }
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const id = unique[next++]!;
      out.set(id, await getOne(call, collection, id));
    }
  };
  await Promise.all(Array.from({ length: Math.min(GET_CONCURRENCY, unique.length) }, worker));
  return out;
}

/** `GET /{collection}` with filters, following `nextCursor` until `max` objects – the portal client's `listObjects`. */
export { listObjects };
