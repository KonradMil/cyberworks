/**
 * Condition evaluation (AND of all conditions). Values are compared by what they are, not by how they are written:
 *
 * - numbers numerically (a numeric string operand counts as a number);
 * - instants (`…T…Z`) and calendar dates (`YYYY-MM-DD`) as points in time (a calendar date = its midnight UTC);
 * - everything else as exact strings / booleans / null (case-sensitive – ids and enum values are);
 * - an array value (multi-select field, `changed` list): `eq` = contains the operand, `neq` = does not contain it,
 *   `in` = contains any of the operands;
 * - missing (absent or null): `empty` is true; `eq null` is true; `gt` / `lt` are false.
 */
import type { Condition, Scalar } from "./definition";
import { lookup } from "./template";

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

function asTime(v: unknown): number | null {
  if (typeof v !== "string" || !INSTANT_RE.test(v)) return null;
  const t = Date.parse(v.length === 10 ? `${v}T00:00:00Z` : v);
  return Number.isNaN(t) ? null : t;
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

export const isEmptyValue = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

function equal(a: unknown, b: Scalar): boolean {
  if (a === undefined || a === null) return b === null;
  if (b === null) return false;
  if (typeof a === "number" || typeof b === "number") {
    const x = asNumber(a);
    const y = asNumber(b);
    return x !== null && y !== null && x === y;
  }
  const ta = asTime(a);
  const tb = asTime(b);
  if (ta !== null && tb !== null) return ta === tb;
  return a === b;
}

/** -1 / 0 / 1, or null when the two cannot be ordered (not both numbers or both dates). */
function order(a: unknown, b: Scalar): number | null {
  const x = asNumber(a);
  const y = asNumber(b);
  if (x !== null && y !== null && (typeof a === "number" || typeof b === "number")) return Math.sign(x - y);
  const ta = asTime(a);
  const tb = asTime(b);
  if (ta !== null && tb !== null) return Math.sign(ta - tb);
  if (x !== null && y !== null) return Math.sign(x - y);
  return null;
}

export function evaluateCondition(c: Condition, scope: Record<string, unknown>): boolean {
  const actual = lookup(scope, c.path);
  const operand = c.value;
  switch (c.op) {
    case "empty":
      return isEmptyValue(actual);
    case "filled":
      return !isEmptyValue(actual);
    case "eq":
      return Array.isArray(actual) ? actual.some((x) => equal(x, operand as Scalar)) : equal(actual, operand as Scalar);
    case "neq":
      return Array.isArray(actual) ? !actual.some((x) => equal(x, operand as Scalar)) : !equal(actual, operand as Scalar);
    case "in": {
      const list = (Array.isArray(operand) ? operand : [operand]) as Scalar[];
      const values = Array.isArray(actual) ? actual : [actual];
      return values.some((x) => list.some((o) => equal(x, o)));
    }
    case "gt":
    case "lt": {
      if (actual === undefined || actual === null || Array.isArray(actual)) return false;
      const o = order(actual, operand as Scalar);
      return o !== null && (c.op === "gt" ? o > 0 : o < 0);
    }
  }
}

/** Index of the first condition that does not hold, or -1 when all hold. */
export function firstFailingCondition(conditions: readonly Condition[], scope: Record<string, unknown>): number {
  return conditions.findIndex((c) => !evaluateCondition(c, scope));
}
