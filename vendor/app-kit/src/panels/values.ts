/**
 * Reading another app's objects for a panel: values at a column path, display values, sort order, scope matching.
 * Pure (no I/O); works on any object of the resource API (contract §3.1) – TableWorks records (`values.<field id>`),
 * KanbanWorks cards (`list.name`), SignWorks envelopes, Bookworks' own `customFields.<key>`.
 */
import type { ColumnFormat, PanelColumn, PanelScope, PanelSort } from "./definition";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The value at a dot path; `undefined` when any segment is missing (a deleted field, an omitted guarded field). */
export function valueAtPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    if (!isRecord(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** Does the object belong to the panel's container (`{property}.ref` equals the scope ref)? No scope = every object. */
export function matchesScope(obj: unknown, scope: PanelScope | null | undefined): boolean {
  if (!scope) return true;
  const v = isRecord(obj) ? obj[scope.property] : undefined;
  return isRecord(v) && v.ref === scope.ref;
}

/**
 * Title of an object for a row: `title`, then `name`, `subject`, `number`; null when none is a non-empty string
 * (the caller then falls back to the `resolve` summary or the id).
 */
export function titleOf(obj: unknown): string | null {
  if (!isRecord(obj)) return null;
  for (const k of ["title", "name", "subject", "number"]) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * What a cell shows; the UI turns it into text (booleans and counts are worded by the host app's translations).
 * `missing` = the path does not exist on the object (deleted field, field the person may not read).
 */
export type DisplayValue =
  | { kind: "empty" }
  | { kind: "missing" }
  | { kind: "text"; text: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "list"; items: string[] }
  /** References only (other objects without a display name): how many. */
  | { kind: "count"; count: number };

export interface FormatOptions {
  locale: string;
  timeZone: string;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function formatDay(s: string, o: FormatOptions): string {
  const [y, m, d] = s.split("-").map(Number);
  // A calendar date has no zone: format it as that day in UTC.
  return new Intl.DateTimeFormat(o.locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

function formatInstant(s: string, o: FormatOptions): string {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return new Intl.DateTimeFormat(o.locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: o.timeZone }).format(d);
}

function formatNumber(n: number, format: ColumnFormat, o: FormatOptions): string {
  if (format === "percent") return new Intl.NumberFormat(o.locale, { style: "percent", maximumFractionDigits: 2 }).format(n);
  return new Intl.NumberFormat(o.locale, { maximumFractionDigits: 4 }).format(n);
}

/** Display text of one scalar or `{ name | title | filename }` object; null when it has none. */
function textOf(v: unknown, format: ColumnFormat, o: FormatOptions): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") {
    if (!v.trim()) return null;
    if ((format === "date" || format === "auto" || format === "datetime") && DAY_RE.test(v)) return formatDay(v, o);
    if ((format === "datetime" || format === "auto" || format === "date") && INSTANT_RE.test(v)) {
      return format === "date" ? formatDay(new Date(v).toISOString().slice(0, 10), o) : formatInstant(v, o);
    }
    return v;
  }
  if (typeof v === "number") return Number.isFinite(v) ? formatNumber(v, format, o) : null;
  if (typeof v === "boolean") return null;
  if (isRecord(v)) {
    if ("error" in v && Object.keys(v).length === 1) return null;
    for (const k of ["name", "title", "label", "filename"]) if (typeof v[k] === "string" && (v[k] as string).trim()) return (v[k] as string).trim();
  }
  return null;
}

/** The display value of one column of one object. */
export function displayValue(obj: unknown, column: Pick<PanelColumn, "path" | "format">, o: FormatOptions): DisplayValue {
  const v = valueAtPath(obj, column.path);
  if (v === undefined) return { kind: "missing" };
  if (v === null) return { kind: "empty" };
  if (typeof v === "boolean") return { kind: "boolean", value: v };
  if (Array.isArray(v)) {
    if (v.length === 0) return { kind: "empty" };
    const items = v.map((x) => (typeof x === "boolean" ? String(x) : textOf(x, column.format, o))).filter((x): x is string => x !== null);
    if (items.length > 0) return { kind: "list", items };
    // e.g. TableWorks `appLink` / `link` values: [{ ref, id }] without names.
    return v.every((x) => isRecord(x) && typeof x.ref === "string") ? { kind: "count", count: v.length } : { kind: "empty" };
  }
  const text = textOf(v, column.format, o);
  return text === null ? { kind: "empty" } : { kind: "text", text };
}

/** Comparable key of a value: numbers as numbers, everything else as display-ish text; null sorts last. */
function sortKey(v: unknown): number | string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") return v.trim() ? v : null;
  if (Array.isArray(v)) return v.length > 0 ? sortKey(v[0]) : null;
  if (isRecord(v)) {
    for (const k of ["name", "title", "label"]) if (typeof v[k] === "string") return v[k] as string;
  }
  return null;
}

const collator = new Intl.Collator("pl", { sensitivity: "base", numeric: true });

/**
 * Sorts objects by a path (stable; empty values last whatever the direction). Mixed numbers and text compare as text.
 * `null` sort keeps the given order.
 */
export function sortObjects<T>(items: readonly T[], sort: PanelSort | null | undefined, objectOf: (item: T) => unknown): T[] {
  if (!sort) return [...items];
  const dir = sort.direction === "desc" ? -1 : 1;
  return items
    .map((item, i) => ({ item, i, key: sortKey(valueAtPath(objectOf(item), sort.path)) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) return a.key === b.key ? a.i - b.i : a.key === null ? 1 : -1;
      const c = typeof a.key === "number" && typeof b.key === "number" ? a.key - b.key : collator.compare(String(a.key), String(b.key));
      return c !== 0 ? c * dir : a.i - b.i;
    })
    .map((x) => x.item);
}

/** Column paths found in sample objects (for column pickers): scalar leaves and named objects, at most `depth` deep. */
export function samplePaths(objects: readonly unknown[], opts: { depth?: number; skip?: readonly string[] } = {}): Array<{ path: string; sample: unknown }> {
  const depth = opts.depth ?? 2;
  const skip = new Set(opts.skip ?? ["ref", "type", "id", "url"]);
  const out = new Map<string, unknown>();
  const visit = (v: unknown, path: string[], level: number) => {
    if (!isRecord(v)) return;
    for (const [k, child] of Object.entries(v)) {
      if (level === 0 && skip.has(k)) continue;
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(k)) continue;
      const p = [...path, k];
      const key = p.join(".");
      const isNamed = isRecord(child) && (typeof child.name === "string" || typeof child.title === "string");
      if (child === null || typeof child !== "object" || Array.isArray(child) || isNamed) {
        if (!out.has(key) || out.get(key) === null || out.get(key) === undefined) out.set(key, child);
      } else if (level + 1 < depth) visit(child, p, level + 1);
    }
  };
  for (const o of objects) visit(o, [], 0);
  return [...out].map(([path, sample]) => ({ path, sample }));
}
