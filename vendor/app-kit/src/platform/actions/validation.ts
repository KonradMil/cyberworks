/**
 * Zod issues of an action input → `details` of `422 validation_failed` (contract §3.5): a JSON Pointer into the
 * request body and a Polish message the caller (an assistant, a run log) can show to the person as it is. Texts are
 * overridable (texts.ts).
 */
import type { z } from "zod";
import { closest } from "../../suggest";
import type { ErrorDetail } from "../http";
import { PL_TEXTS, type PlatformTexts } from "../texts";

/** RFC 6901 pointer from a path of keys / indexes. */
export function pointer(path: ReadonlyArray<PropertyKey>): string {
  return path.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

function valueAt(input: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let v = input;
  for (const k of path) {
    if (!v || typeof v !== "object") return undefined;
    v = (v as Record<string | number, unknown>)[k as string | number];
  }
  return v;
}

const list = (values: readonly unknown[]) => values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ");

/** One Polish sentence for one issue; `missing` = nothing was sent at the issue's path. */
export function polishIssueMessage(issue: z.core.$ZodIssue, missing: boolean, texts: PlatformTexts = PL_TEXTS): string {
  const t = texts.validation;
  // An own message KEY on any check (`z.array(…).min(1, "actions_required")`) wins over the generic sentence.
  if (issue.code !== "custom" && Object.hasOwn(t.custom, issue.message)) return t.custom[issue.message]!;
  if (missing && issue.code !== "custom") return t.required;
  switch (issue.code) {
    case "invalid_type":
      return t.type(t.types[issue.expected] ?? issue.expected);
    case "too_small": {
      const min = Number(issue.minimum);
      if (issue.origin === "string") return t.tooShort(min);
      if (issue.origin === "array" || issue.origin === "set") return t.tooFew(min);
      return t.tooSmall(min);
    }
    case "too_big": {
      const max = Number(issue.maximum);
      if (issue.origin === "string") return t.tooLong(max);
      if (issue.origin === "array" || issue.origin === "set") return t.tooMany(max);
      return t.tooBig(max);
    }
    case "invalid_format":
      return t.format[issue.format] ?? t.format.regex ?? t.invalid;
    case "invalid_value":
      return t.oneOf(list(issue.values));
    case "invalid_union": {
      const options = (issue as { options?: unknown[] }).options;
      return Array.isArray(options) && options.length > 0 ? t.oneOf(list(options)) : t.invalid;
    }
    case "unrecognized_keys":
      return t.unknownProperty;
    case "custom":
      return t.custom[issue.message] ?? issue.message;
    default:
      return t.invalid;
  }
}

/**
 * Zod issues → `details`. An unknown property is reported at its own path; `input` (the request body) tells a
 * missing value ("To pole jest wymagane.") from a wrong one. At most 50 details.
 */
export function zodDetails(err: z.ZodError, input?: unknown, texts: PlatformTexts = PL_TEXTS): ErrorDetail[] {
  const out: ErrorDetail[] = [];
  for (const issue of err.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const k of issue.keys) out.push({ path: pointer([...issue.path, k]), message: texts.validation.unknownProperty });
      continue;
    }
    const got = input !== undefined ? valueAt(input, issue.path) : undefined;
    const missing = input !== undefined && got === undefined;
    const detail: ErrorDetail = { path: pointer(issue.path), message: polishIssueMessage(issue, missing, texts) };
    // A name that does not exist (an enum value, a discriminator): the valid names closest to it (§3.5 `allowed`).
    const names =
      issue.code === "invalid_value"
        ? issue.values.filter((v): v is string => typeof v === "string")
        : issue.code === "invalid_union"
          ? ((issue as { options?: unknown[] }).options ?? []).filter((v): v is string => typeof v === "string")
          : [];
    if (!missing && typeof got === "string" && names.length > 0) detail.allowed = closest(got, names, names.length);
    out.push(detail);
  }
  return out.slice(0, 50);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Keys of the request body that a non-strict schema silently dropped (TableWorks' rule): each one an unknown-property
 * detail at its own path. Arrays are compared item by item (only when the lengths match – a transform that dedupes
 * items only affects plain values); an `undefined` value is the same as not sending the key.
 */
export function droppedKeys(raw: unknown, parsed: unknown, texts: PlatformTexts = PL_TEXTS, path: Array<string | number> = []): ErrorDetail[] {
  if (Array.isArray(raw) && Array.isArray(parsed)) {
    if (raw.length !== parsed.length) return [];
    return raw.flatMap((item, i) => droppedKeys(item, parsed[i], texts, [...path, i]));
  }
  if (!isPlainObject(raw) || !isPlainObject(parsed)) return [];
  const out: ErrorDetail[] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in parsed)) {
      if (v !== undefined) out.push({ path: pointer([...path, k]), message: texts.validation.unknownProperty });
      continue;
    }
    out.push(...droppedKeys(v, parsed[k], texts, [...path, k]));
  }
  return out;
}

/**
 * `additionalProperties: false` on every object schema with `properties` that does not set it – the published form of
 * `refuseUnknownProperties`. Values of `const` / `default` / `enum` / `examples` are data and left alone.
 */
export function closeObjects<T>(schema: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isPlainObject(node)) return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) out[k] = k === "const" || k === "default" || k === "enum" || k === "examples" ? v : walk(v);
    if (isPlainObject(out.properties) && out.additionalProperties === undefined) out.additionalProperties = false;
    return out;
  };
  return walk(schema) as T;
}
