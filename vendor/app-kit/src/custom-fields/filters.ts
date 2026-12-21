/**
 * Filtering objects by a custom field (pure part): parsing a filter value and turning it into a storage-level PLAN
 * that a SQL adapter executes on the `jsonb` column (see `src/server/custom-fields/sql.ts`).
 *
 * Every plan except the negative ones is answerable by a GIN index on the column (`@>` containment, `?` key
 * existence), so the common filters – a select option, a ticked checkbox, an exact registration number, "filled
 * in" – stay index-backed on large tables:
 *
 * | filter                         | plan                                                   | indexed |
 * |--------------------------------|--------------------------------------------------------|---------|
 * | text types = v                 | `@> {k: v}` OR `@> {k: V}` OR `@> {k: v'}` (as typed, upper, lower) | yes |
 * | number = n, date = d           | `@> {k: n}`                                            | yes     |
 * | single select = id             | `@> {k: id}`                                           | yes     |
 * | multi select has id            | `@> {k: [id]}`                                         | yes     |
 * | checkbox ticked                | `@> {k: true}`                                         | yes     |
 * | checkbox not ticked            | NOT `@> {k: true}`                                     | no      |
 * | filled in                      | `? k`                                                  | yes     |
 * | empty                          | NOT `? k`                                              | no      |
 *
 * Text matching is exact on the whole (trimmed) value: substring search would need a trigram index per field.
 */
import { isValidDate } from "./values";
import { LIMITS, TEXT_TYPES, type FieldDefinition, type FieldValue } from "./types";

/** Special filter values (URL-safe, cannot collide with option ids, dates or numbers). */
export const FILTER_EMPTY = "__empty";
export const FILTER_FILLED = "__filled";

export type FieldFilter =
  | { key: string; op: "eq"; value: FieldValue }
  | { key: string; op: "empty" | "filled" };

export type FilterPlan =
  /** Matches when the column contains ANY of the documents. */
  | { kind: "contains_any"; documents: Array<Record<string, FieldValue>> }
  | { kind: "not_contains"; document: Record<string, FieldValue> }
  | { kind: "has_key"; key: string }
  | { kind: "lacks_key"; key: string };

/**
 * Parses a filter value for one definition (as sent in a URL). Returns null when the value is not a valid filter
 * for that field – callers ignore such a filter rather than failing the whole list.
 */
export function parseFilter(def: FieldDefinition, raw: string): FieldFilter | null {
  const v = raw.trim();
  if (!v) return null;
  if (v === FILTER_EMPTY) return { key: def.key, op: "empty" };
  if (v === FILTER_FILLED) return { key: def.key, op: "filled" };
  switch (def.type) {
    case "checkbox":
      return v === "true" || v === "false" ? { key: def.key, op: "eq", value: v === "true" } : null;
    case "number": {
      const n = Number(v.replace(",", "."));
      return /^[+-]?\d+([.,]\d+)?$/.test(v) && Number.isFinite(n) ? { key: def.key, op: "eq", value: n } : null;
    }
    case "date":
      return isValidDate(v) ? { key: def.key, op: "eq", value: v } : null;
    case "single_select":
    case "multi_select":
      // Archived options are still filterable (old objects hold them).
      return def.options.some((o) => o.id === v) ? { key: def.key, op: "eq", value: v } : null;
    default:
      return v.length <= LIMITS.longText ? { key: def.key, op: "eq", value: v } : null;
  }
}

export function filterPlan(def: FieldDefinition, filter: FieldFilter): FilterPlan {
  const k = def.key;
  if (filter.op !== "eq") {
    if (filter.op === "empty") return def.type === "checkbox" ? { kind: "not_contains", document: { [k]: true } } : { kind: "lacks_key", key: k };
    return def.type === "checkbox" ? { kind: "contains_any", documents: [{ [k]: true }] } : { kind: "has_key", key: k };
  }
  const value = filter.value;
  if (def.type === "checkbox") {
    return value === true ? { kind: "contains_any", documents: [{ [k]: true }] } : { kind: "not_contains", document: { [k]: true } };
  }
  if (def.type === "multi_select") return { kind: "contains_any", documents: [{ [k]: [String(value)] }] };
  if (TEXT_TYPES.includes(def.type) && typeof value === "string") {
    const variants = [...new Set([value, value.toUpperCase(), value.toLowerCase()])];
    return { kind: "contains_any", documents: variants.map((s) => ({ [k]: s })) };
  }
  return { kind: "contains_any", documents: [{ [k]: value }] };
}
