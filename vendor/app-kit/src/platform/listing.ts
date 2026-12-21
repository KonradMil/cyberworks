/**
 * List conventions (contract §3.2): ordered by (updatedAt, id) ascending, opaque keyset cursor, `updatedSince`,
 * resource filters (one value each, or `repeatable` with `maxValues` – e.g. `id` for "get many").
 *
 * The cursor keeps Postgres' own text form of `updated_at` (microseconds) – a JS Date would drop precision and skip
 * or repeat rows that share a millisecond. `updatedAt` may be an SQL expression (`coalesce(…)`, `greatest(…)`) when
 * an object's change time is derived (a response's submission, an envelope's recipients).
 */
import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ApiProblem, clip, invalidRequest } from "./http";
import { UUID_RE } from "./refs";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export interface CursorKey {
  /** `updated_at::text` */
  u: string;
  i: string;
}

export interface ListQuery {
  limit: number;
  after: CursorKey | null;
  updatedSince: Date | null;
  /** Single-valued filters. */
  filters: Record<string, string>;
  /** Repeatable filters (deduplicated values; absent when not given). */
  multi: Record<string, string[]>;
}

export interface FilterDef {
  name: string;
  description: string;
  schema: z.ZodType<string>;
  /** Makes the filter repeatable (matches any of the values) with at most this many values (contract §3.2). */
  maxValues?: number;
}

/** Manifest form of a filter (contract §4). */
export function manifestFilter(f: FilterDef) {
  return {
    name: f.name,
    description: f.description,
    schema: z.toJSONSchema(f.schema, { io: "input" }),
    ...(f.maxValues ? { repeatable: true, maxValues: f.maxValues } : {}),
  };
}

export type Keyed = { updatedAt: PgColumn | SQL; id: PgColumn | SQL };

const PG_TIMESTAMP_RE = /^\d{4,}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d){0,2}$/;

export function encodeCursor(key: CursorKey): string {
  return Buffer.from(JSON.stringify([key.u, key.i])).toString("base64url");
}

export function decodeCursor(raw: string): CursorKey | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 2) return null;
    const [u, i] = v as unknown[];
    if (typeof u !== "string" || typeof i !== "string" || !PG_TIMESTAMP_RE.test(u) || !UUID_RE.test(i)) return null;
    return { u, i };
  } catch {
    return null;
  }
}

const instant = z.iso.datetime({ offset: true });

export function parseInstant(name: string, raw: string): Date {
  if (!instant.safeParse(raw).success) throw new ApiProblem(invalidRequest(`${name}: expected an ISO 8601 instant`));
  return new Date(raw);
}

export function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (raw === null) return fallback;
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > max) {
    throw new ApiProblem(invalidRequest(`limit: expected an integer 1–${max}`));
  }
  return Number(raw);
}

/** Rejects repeated and unknown parameters, so a typo never silently returns unfiltered data. */
export function singleParams(url: URL, allowed: Iterable<string>): Map<string, string> {
  const ok = new Set(allowed);
  const out = new Map<string, string>();
  for (const [k, v] of url.searchParams) {
    if (!ok.has(k)) throw new ApiProblem(invalidRequest(`unknown parameter: ${clip(k)}`));
    if (out.has(k)) throw new ApiProblem(invalidRequest(`repeated parameter: ${clip(k)}`));
    out.set(k, v);
  }
  return out;
}

export function parseListQuery(url: URL, filterDefs: readonly FilterDef[]): ListQuery {
  const repeatable = filterDefs.filter((f) => f.maxValues);
  const multi: Record<string, string[]> = {};
  const single = new URL(url);
  for (const f of repeatable) {
    const values = url.searchParams.getAll(f.name);
    single.searchParams.delete(f.name);
    if (values.length === 0) continue;
    if (values.length > f.maxValues!) throw new ApiProblem(invalidRequest(`${f.name}: at most ${f.maxValues} values`));
    const parsed: string[] = [];
    for (const v of values) {
      const r = f.schema.safeParse(v);
      if (!r.success) throw new ApiProblem(invalidRequest(`${f.name}: invalid value`));
      parsed.push(r.data);
    }
    multi[f.name] = [...new Set(parsed)];
  }
  const singles = filterDefs.filter((f) => !f.maxValues);
  const params = singleParams(single, ["limit", "cursor", "updatedSince", ...singles.map((f) => f.name)]);
  const cursor = params.get("cursor");
  const after = cursor === undefined ? null : decodeCursor(cursor);
  if (cursor !== undefined && !after) throw new ApiProblem(invalidRequest("cursor: not a cursor returned by this API"));
  const since = params.get("updatedSince");
  const filters: Record<string, string> = {};
  for (const f of singles) {
    const raw = params.get(f.name);
    if (raw === undefined) continue;
    const parsed = f.schema.safeParse(raw);
    if (!parsed.success) throw new ApiProblem(invalidRequest(`${f.name}: invalid value`));
    filters[f.name] = parsed.data;
  }
  return {
    limit: parseLimit(params.get("limit") ?? null, DEFAULT_LIMIT, MAX_LIMIT),
    after,
    updatedSince: since === undefined ? null : parseInstant("updatedSince", since),
    filters,
    multi,
  };
}

/** `updatedSince` and cursor conditions; AND them with the resource's own conditions. */
export function keysetConditions(key: Keyed, q: Pick<ListQuery, "after" | "updatedSince">): SQL[] {
  const conds: SQL[] = [];
  if (q.updatedSince) conds.push(sql`(${key.updatedAt}) >= ${q.updatedSince.toISOString()}::timestamptz`);
  if (q.after) conds.push(sql`((${key.updatedAt}), (${key.id})) > (${q.after.u}::timestamptz, ${q.after.i}::uuid)`);
  return conds;
}

export const keysetOrder = (key: Keyed): SQL[] => [sql`(${key.updatedAt}) asc`, sql`(${key.id}) asc`];
/** Select this as the row's cursor `u`. */
export const updatedAtText = (key: Keyed) => sql<string>`(${key.updatedAt})::text`;

