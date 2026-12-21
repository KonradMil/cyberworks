/**
 * VALUES of custom fields (pure): validation of input, the stored/API JSON form and the API projection.
 *
 * Stored form = API form (one codec, no translation layer):
 *
 * | type                         | value                                                      |
 * |------------------------------|------------------------------------------------------------|
 * | text, long_text, email, phone, url | string (trimmed, never empty)                        |
 * | number                       | JSON number (finite, |n| ≤ 1e15)                            |
 * | checkbox                     | `true` (unticked = not stored; the API shows `false`)        |
 * | date                         | `"YYYY-MM-DD"` – a calendar date, no time and no zone       |
 * | single_select                | option id (string)                                          |
 * | multi_select                 | array of option ids, in the options' display order, ≥ 1     |
 *
 * Empty input (`null`, `""`, `[]`, `false` for a checkbox) clears a value: the key is removed. Values of archived
 * definitions are preserved by every write and hidden by the projection.
 */
import { activeDefinitions } from "./definitions";
import { LIMITS, type FieldDefinition, type FieldError, type FieldValue, type FieldValues, type Result } from "./types";

export type WriteMode =
  /** The whole set of active fields is submitted (panel form, create): missing keys are cleared, `required` applies to all. */
  | "replace"
  /** Only the given keys change (API-style partial update): `required` applies to keys that are being cleared. */
  | "patch";

export interface ValidateOptions {
  mode: WriteMode;
  /** Values stored now (`{}` for a new object). Archived options already held stay valid. */
  current?: FieldValues | null;
}

export interface ValidatedValues {
  /** The complete object to store (archived and untouched keys carried over). */
  values: FieldValues;
  /** Whether any value differs from `current`. */
  changed: boolean;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()./-]+$/;
const NUMBER_RE = /^[+-]?\d+([.,]\d+)?$/;

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

export function isValidDate(s: string): boolean {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < LIMITS.minYear || y > LIMITS.maxYear || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function text(def: FieldDefinition, v: unknown, max: number): { value?: string; error?: FieldError } {
  if (typeof v !== "string") return { error: { path: def.key, code: "invalid_type", params: { expected: "string" } } };
  const s = v.trim();
  if (s.length > max) return { error: { path: def.key, code: "too_long", params: { max } } };
  return { value: s };
}

/** One non-empty input value → stored value, or an error. `held` = the value stored now (archived options stay valid). */
function normalizeOne(def: FieldDefinition, v: unknown, held: FieldValue | undefined): { value?: FieldValue | null; error?: FieldError } {
  const err = (code: FieldError["code"], params?: FieldError["params"]) => ({ error: { path: def.key, code, params } });
  switch (def.type) {
    case "text":
      return text(def, v, LIMITS.text);
    case "long_text":
      return text(def, v, LIMITS.longText);
    case "email": {
      const r = text(def, v, LIMITS.email);
      if (r.error) return r;
      return EMAIL_RE.test(r.value!) ? r : err("invalid_email");
    }
    case "phone": {
      const r = text(def, v, LIMITS.phone);
      if (r.error) return r;
      const digits = r.value!.replace(/\D/g, "").length;
      return PHONE_RE.test(r.value!) && digits >= 3 && digits <= 20 ? r : err("invalid_phone");
    }
    case "url": {
      const r = text(def, v, LIMITS.url);
      if (r.error) return r;
      try {
        const u = new URL(r.value!);
        if (u.protocol !== "http:" && u.protocol !== "https:") return err("invalid_url");
      } catch {
        return err("invalid_url");
      }
      return r;
    }
    case "number": {
      let n: number;
      if (typeof v === "number") n = v;
      else if (typeof v === "string" && NUMBER_RE.test(v.trim())) n = Number(v.trim().replace(",", "."));
      else return err("invalid_number");
      if (!Number.isFinite(n)) return err("invalid_number");
      if (Math.abs(n) > LIMITS.number) return err("out_of_range", { max: LIMITS.number });
      return { value: Object.is(n, -0) ? 0 : n };
    }
    case "checkbox":
      if (typeof v !== "boolean") return err("invalid_type", { expected: "boolean" });
      return { value: v ? true : null };
    case "date":
      if (typeof v !== "string") return err("invalid_type", { expected: "string" });
      return isValidDate(v.trim()) ? { value: v.trim() } : err("invalid_date");
    case "single_select": {
      if (typeof v !== "string") return err("invalid_type", { expected: "string" });
      const opt = def.options.find((o) => o.id === v);
      if (!opt || (opt.archived && held !== v)) return err("unknown_option", { option: v.slice(0, 60) });
      return { value: v };
    }
    case "multi_select": {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return err("invalid_type", { expected: "array of strings" });
      const heldIds = new Set(Array.isArray(held) ? held : []);
      const wanted = new Set(v as string[]);
      for (const id of wanted) {
        const opt = def.options.find((o) => o.id === id);
        if (!opt || (opt.archived && !heldIds.has(id))) return err("unknown_option", { option: id.slice(0, 60) });
      }
      // Stored in the options' display order, without duplicates.
      return { value: def.options.filter((o) => wanted.has(o.id)).map((o) => o.id) };
    }
  }
}

const isEmptyStored = (v: FieldValue | null | undefined) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);

/**
 * Validates `input` (`{ key: value }`, `null`/`undefined` = nothing submitted) against the definitions of one target
 * and returns the complete object to store. Unknown and archived keys are rejected (`unknown_field`).
 */
export function validateValues(defs: readonly FieldDefinition[], input: unknown, opts: ValidateOptions): Result<ValidatedValues> {
  const current: FieldValues = opts.current && isPlainObject(opts.current) ? opts.current : {};
  if (input !== null && input !== undefined && !isPlainObject(input)) return { ok: false, errors: [{ path: "", code: "not_an_object" }] };
  const given = (input ?? {}) as Record<string, unknown>;

  const active = activeDefinitions(defs);
  const byKey = new Map(active.map((d) => [d.key, d]));
  const errors: FieldError[] = [];
  for (const key of Object.keys(given)) if (!byKey.has(key)) errors.push({ path: key, code: "unknown_field" });

  const next: FieldValues = { ...current };
  for (const def of active) {
    const present = Object.prototype.hasOwnProperty.call(given, def.key);
    if (!present && opts.mode === "patch") continue;
    const raw = present ? given[def.key] : undefined;
    let value: FieldValue | null = null;
    if (!isEmpty(raw)) {
      const r = normalizeOne(def, raw, current[def.key]);
      if (r.error) {
        errors.push(r.error);
        continue;
      }
      value = r.value ?? null;
    }
    if (isEmptyStored(value)) {
      if (def.required) errors.push({ path: def.key, code: "required" });
      delete next[def.key];
    } else {
      next[def.key] = value!;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { values: next, changed: !sameValues(current, next) } };
}

function canonical(v: FieldValues): string {
  return JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]]));
}

export function sameValues(a: FieldValues, b: FieldValues): boolean {
  return canonical(a) === canonical(b);
}

/**
 * The API / display form of one object's values: every ACTIVE field is present – `null` when empty, `false` for an
 * unticked checkbox – and archived fields are left out. Malformed stored values (should not happen) read as empty.
 */
export function projectValues(defs: readonly FieldDefinition[], stored: unknown): Record<string, FieldValue | null> {
  const values = isPlainObject(stored) ? (stored as FieldValues) : {};
  const out: Record<string, FieldValue | null> = {};
  for (const def of activeDefinitions(defs)) {
    const v = values[def.key];
    out[def.key] = def.type === "checkbox" ? v === true : v === undefined ? null : v;
  }
  return out;
}

/** Values without the keys of the given definitions (used when a definition is deleted). */
export function withoutKeys(values: FieldValues, keys: readonly string[]): FieldValues {
  const out = { ...values };
  for (const k of keys) delete out[k];
  return out;
}
