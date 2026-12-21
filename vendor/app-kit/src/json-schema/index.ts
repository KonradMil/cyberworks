/**
 * The ONE JSON Schema (draft 2020-12) subset of the platform – formerly four copies (Bookworks / SignWorks / FormWorks
 * `lib/automations/json-schema.ts`, TableWorks `packages/core/src/json-schema.ts`, KanbanWorks
 * `server/automation/model/cross-app.ts`). Enough to check action inputs from manifests (contract §4 – `input` is a
 * JSON Schema of type `object` with `additionalProperties: false`), to describe values for editors and to build forms.
 * Unknown keywords are ignored (consumers ignore what they do not know); the target app validates again anyway.
 * Pure and isomorphic.
 *
 * - validation: type (incl. arrays of types), const, enum, anyOf / oneOf (one passing branch is enough), allOf,
 *   properties, required, additionalProperties (false or a schema), items, minItems / maxItems, minLength /
 *   maxLength, pattern, minimum / maximum / exclusiveMinimum / exclusiveMaximum, format (uuid, date-time, date, email);
 * - dynamic mode (save time): a string holding a placeholder is only known at run time. A value that is a single
 *   bare placeholder may become any JSON type and is not checked; a string mixing text and placeholders is a string,
 *   so only "is a string allowed here" is checked. Required and unknown properties are always checked. The
 *   placeholder syntax is a parameter (`PlaceholderSyntax`, default `{{…}}`);
 * - describing values: `schemaFields` (condition operands, placeholder pickers), `schemaTypes`, `schemaAt`;
 * - forms: `orderedProperties`, `schemaProperties`, `pointerToDots`, `forEachStringLeaf`;
 * - hints (contract §4): `x-mikroapps-resource` (`resourceHintOf`, `hintedIds`, `hintedIdsDeep`, `hintedTypes`) and
 *   `x-mikroapps-keys-from` / `x-mikroapps-values-from` (keys-from.ts).
 */
export type JsonSchema = Record<string, unknown> | boolean;

export interface SchemaIssue {
  /** JSON Pointer into the checked value (`""` = the value itself). */
  path: string;
  code: "type" | "required" | "unknown_property" | "enum" | "const" | "too_short" | "too_long" | "pattern" | "format" | "too_small" | "too_big";
  /** Parameters for the message: expected types, allowed values, limits, the property name. */
  params?: Record<string, unknown>;
}

const FORMAT_RE: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  "date-time": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

/** One RFC 6901 pointer segment. */
export const pointerPart = (k: string | number) => `/${String(k).replace(/~/g, "~0").replace(/\//g, "~1")}`;

function typeOfValue(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function typeMatches(expected: string, actual: string): boolean {
  return expected === actual || (expected === "number" && actual === "integer");
}

/** The schema as an object (`true` / `false` / arrays / anything else → null). */
export function asObjectSchema(s: JsonSchema | undefined | unknown): Record<string, unknown> | null {
  return s && typeof s === "object" && !Array.isArray(s) ? (s as Record<string, unknown>) : null;
}

function patternOk(pattern: string, v: string): boolean {
  try {
    return new RegExp(pattern, "u").test(v);
  } catch {
    return true; // a pattern this engine cannot compile is ignored, the target validates anyway
  }
}

/** Whether `schema` (or one of its anyOf / oneOf branches) accepts some string. */
export function allowsString(schema: JsonSchema | undefined): boolean {
  const s = asObjectSchema(schema);
  if (schema === true || !s) return schema !== false;
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches)) return branches.some((b) => allowsString(b as JsonSchema));
  }
  if (s.const !== undefined) return typeof s.const === "string";
  if (Array.isArray(s.enum)) return s.enum.some((e) => typeof e === "string");
  const t = s.type;
  if (t === undefined) return true;
  return Array.isArray(t) ? t.includes("string") : t === "string";
}

/**
 * How placeholders look in the values being checked. Default: the kit's `{{path | formatter}}` syntax
 * (automations/template.ts). KanbanWorks' `{karta}` / `{krok1.id}` editor passes its own predicates.
 */
export interface PlaceholderSyntax {
  /** The string holds a placeholder (its value is only known at run time). */
  isDynamic(s: string): boolean;
  /** The string is exactly one bare placeholder (it may become any JSON type). */
  isWhole(s: string): boolean;
}

/** `{{…}}` – a whole placeholder is one `{{path}}` without formatters (`|`). */
export const MUSTACHE: PlaceholderSyntax = {
  isDynamic: (s) => s.includes("{{"),
  isWhole: (s) => /^\{\{\s*[A-Za-z0-9_.-]+\s*\}\}$/.test(s),
};

export interface ValidateOptions {
  /** Placeholders allowed (save time) – see the module comment. */
  dynamic?: boolean;
  /** Default `MUSTACHE`. */
  placeholders?: PlaceholderSyntax;
}

export function validateJsonSchema(schema: JsonSchema, value: unknown, opts: ValidateOptions = {}): SchemaIssue[] {
  const out: SchemaIssue[] = [];
  check(schema, value, "", opts, out);
  return out;
}

function check(schema: JsonSchema, v: unknown, path: string, opts: ValidateOptions, out: SchemaIssue[]): void {
  if (schema === true || schema === undefined) return;
  if (schema === false) {
    out.push({ path, code: "type", params: { expected: [] } });
    return;
  }
  const s = schema;

  const ph = opts.placeholders ?? MUSTACHE;
  if (opts.dynamic && typeof v === "string" && ph.isDynamic(v)) {
    if (ph.isWhole(v)) return;
    if (!allowsString(s)) out.push({ path, code: "type", params: { expected: expectedTypes(s) } });
    return;
  }

  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches) && branches.length > 0) {
      const results = branches.map((b) => {
        const issues: SchemaIssue[] = [];
        check(b as JsonSchema, v, path, opts, issues);
        return issues;
      });
      if (!results.some((r) => r.length === 0)) {
        // Report the branch that got furthest (fewest issues) – usually the one the author meant.
        out.push(...results.reduce((a, b) => (b.length < a.length ? b : a)));
        return;
      }
    }
  }
  if (Array.isArray(s.allOf)) for (const b of s.allOf) check(b as JsonSchema, v, path, opts, out);

  if (s.const !== undefined && JSON.stringify(s.const) !== JSON.stringify(v)) {
    out.push({ path, code: "const", params: { allowed: [s.const] } });
    return;
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
    out.push({ path, code: "enum", params: { allowed: s.enum } });
    return;
  }
  const types = s.type === undefined ? null : Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
  const actual = typeOfValue(v);
  if (types && !types.some((t) => typeMatches(t, actual))) {
    out.push({ path, code: "type", params: { expected: types } });
    return;
  }

  if (typeof v === "string") {
    const len = [...v].length;
    if (typeof s.minLength === "number" && len < s.minLength) out.push({ path, code: "too_short", params: { min: s.minLength } });
    if (typeof s.maxLength === "number" && len > s.maxLength) out.push({ path, code: "too_long", params: { max: s.maxLength } });
    const fmt = typeof s.format === "string" ? FORMAT_RE[s.format] : undefined;
    if (fmt && !fmt.test(v)) out.push({ path, code: "format", params: { format: s.format } });
    else if (typeof s.pattern === "string" && !patternOk(s.pattern, v)) out.push({ path, code: "pattern" });
  }
  if (typeof v === "number") {
    if (typeof s.minimum === "number" && v < s.minimum) out.push({ path, code: "too_small", params: { min: s.minimum } });
    if (typeof s.maximum === "number" && v > s.maximum) out.push({ path, code: "too_big", params: { max: s.maximum } });
    if (typeof s.exclusiveMinimum === "number" && v <= s.exclusiveMinimum) out.push({ path, code: "too_small", params: { min: s.exclusiveMinimum } });
    if (typeof s.exclusiveMaximum === "number" && v >= s.exclusiveMaximum) out.push({ path, code: "too_big", params: { max: s.exclusiveMaximum } });
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === "number" && v.length < s.minItems) out.push({ path, code: "too_short", params: { min: s.minItems } });
    if (typeof s.maxItems === "number" && v.length > s.maxItems) out.push({ path, code: "too_long", params: { max: s.maxItems } });
    if (s.items !== undefined) v.forEach((item, i) => check(s.items as JsonSchema, item, path + pointerPart(i), opts, out));
  }
  if (actual === "object") {
    const obj = v as Record<string, unknown>;
    const props = (asObjectSchema(s.properties as JsonSchema) ?? {}) as Record<string, JsonSchema>;
    if (Array.isArray(s.required)) {
      for (const r of s.required as string[]) {
        if (obj[r] === undefined) out.push({ path: path + pointerPart(r), code: "required" });
      }
    }
    for (const [k, val] of Object.entries(obj)) {
      if (val === undefined) continue;
      if (k in props) check(props[k]!, val, path + pointerPart(k), opts, out);
      else if (s.additionalProperties === false) out.push({ path: path + pointerPart(k), code: "unknown_property", params: { name: k } });
      else if (s.additionalProperties !== undefined) check(s.additionalProperties as JsonSchema, val, path + pointerPart(k), opts, out);
    }
  }
}

function expectedTypes(s: Record<string, unknown>): string[] {
  if (Array.isArray(s.type)) return s.type as string[];
  if (typeof s.type === "string") return [s.type];
  return [];
}

// --- describing values (placeholder picker, condition fields) ----------------------------------------------------

export type FieldKind = "string" | "number" | "boolean" | "instant" | "date" | "id" | "enum" | "array" | "object" | "unknown";

export interface FieldOption {
  value: string | number | boolean;
  label: string;
}

/** One value a rule can read: a condition operand or a placeholder. */
export interface FieldInfo {
  /** Full path: `event.status`, `object.customer.firstName`, `steps.karta.id`. */
  path: string;
  kind: FieldKind;
  /** Human label (Polish in Bookworks); falls back to the path in the editor. */
  label?: string;
  /** Known values (enums, select options, the company's services); see `strictOptions`. */
  options?: FieldOption[];
  /**
   * Values outside `options` are an error (an enum, a service that must exist). A condition on a deleted service or
   * select option then fails validation – visibly – instead of silently never matching.
   */
  strictOptions?: boolean;
  nullable?: boolean;
}

function kindOf(s: Record<string, unknown>): { kind: FieldKind; nullable: boolean; options?: FieldOption[] } {
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches)) {
      const nonNull = branches.filter((b) => asObjectSchema(b as JsonSchema)?.type !== "null") as JsonSchema[];
      const nullable = nonNull.length < branches.length;
      if (nonNull.length === 1) return { ...kindOf(asObjectSchema(nonNull[0]) ?? {}), nullable };
      return { kind: "unknown", nullable };
    }
  }
  const types = Array.isArray(s.type) ? (s.type as string[]) : typeof s.type === "string" ? [s.type] : [];
  const nullable = types.includes("null");
  const t = types.find((x) => x !== "null");
  if (s.const !== undefined) return { kind: "enum", nullable, options: [{ value: s.const as string, label: String(s.const) }] };
  if (Array.isArray(s.enum)) {
    return { kind: "enum", nullable, options: (s.enum as Array<string | number | boolean>).filter((e) => e !== null).map((e) => ({ value: e, label: String(e) })) };
  }
  switch (t) {
    case "string":
      if (s.format === "date-time") return { kind: "instant", nullable };
      if (s.format === "date") return { kind: "date", nullable };
      if (s.format === "uuid") return { kind: "id", nullable };
      return { kind: "string", nullable };
    case "number":
    case "integer":
      return { kind: "number", nullable };
    case "boolean":
      return { kind: "boolean", nullable };
    case "array":
      return { kind: "array", nullable };
    case "object":
      return { kind: "object", nullable };
    default:
      return { kind: "unknown", nullable };
  }
}

/** The one non-null branch of `anyOf` / `oneOf: [X, null]` (a nullable value), else the schema itself. */
function nonNullBranch(s: Record<string, unknown>): Record<string, unknown> {
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (!Array.isArray(branches)) continue;
    const nonNull = branches.filter((b) => asObjectSchema(b as JsonSchema)?.type !== "null");
    if (nonNull.length === 1 && nonNull.length < branches.length) return asObjectSchema(nonNull[0] as JsonSchema) ?? s;
  }
  return s;
}

/**
 * The values described by an object schema, as fields under `prefix` (`object`, `event`, `steps.karta`). Nested
 * objects are descended up to `depth` levels – also a nullable object (`anyOf` / `oneOf` with one non-null object
 * branch), whose fields are then all `nullable`; arrays and free-form objects are one field.
 */
export function schemaFields(schema: JsonSchema | undefined, prefix: string, depth = 3): FieldInfo[] {
  const s = asObjectSchema(schema);
  if (!s) return [];
  const props = asObjectSchema(s.properties as JsonSchema);
  if (!props) return [];
  const out: FieldInfo[] = [];
  for (const [key, sub] of Object.entries(props)) {
    const ss = asObjectSchema(sub as JsonSchema) ?? {};
    const info = kindOf(ss);
    const path = `${prefix}.${key}`;
    const nested =
      info.kind === "object" && depth > 1
        ? schemaFields(nonNullBranch(ss), path, depth - 1).map((f) => (info.nullable ? { ...f, nullable: true } : f))
        : [];
    // A nullable object stays a field of its own as well (it was one before: "is empty" conditions keep working).
    if (nested.length > 0 && info.nullable) out.push({ path, kind: "object", nullable: true, ...(typeof ss.description === "string" ? { label: ss.description } : {}) }, ...nested);
    else if (nested.length > 0) out.push(...nested);
    else
      out.push({
        path,
        kind: info.kind,
        ...(typeof ss.description === "string" ? { label: ss.description } : {}),
        ...(info.options ? { options: info.options, strictOptions: info.kind === "enum" } : {}),
        ...(info.nullable ? { nullable: true } : {}),
      });
  }
  return out;
}

/** Manifest hint (contract §4): a string property holding the id of an object of this resource type. */
export const RESOURCE_HINT = "x-mikroapps-resource";

/** The resource type a property's ids point to (`kanbanworks.list`), looking through `anyOf: [X, null]`; else null. */
export function resourceHintOf(schema: JsonSchema | undefined): string | null {
  const s = asObjectSchema(schema);
  if (!s) return null;
  if (typeof s[RESOURCE_HINT] === "string") return s[RESOURCE_HINT] as string;
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches)) {
      const hints = branches.map((b) => resourceHintOf(b as JsonSchema)).filter((h): h is string => h !== null);
      if (hints.length === 1) return hints[0]!;
    }
  }
  return null;
}

/**
 * Object ids in an input object, by its schema's hints: a hinted string property, or an array whose items are
 * hinted (top-level properties). Placeholders are skipped – they are only known at run time.
 */
export function hintedIds(schema: JsonSchema | undefined, input: unknown, placeholders: PlaceholderSyntax = MUSTACHE): Array<{ key: string; type: string; id: string }> {
  return hintedIdsDeep(schema, input, placeholders, 1).map(({ key, type, id }) => ({ key, type, id }));
}

/**
 * Like `hintedIds`, descending into nested object properties (KanbanWorks): `path` is the dotted path of the value
 * (`position.afterCardId`, `labelIds.0`), `key` its top-level property.
 */
export function hintedIdsDeep(
  schema: JsonSchema | undefined,
  input: unknown,
  placeholders: PlaceholderSyntax = MUSTACHE,
  depth = 8,
  path = "",
): Array<{ key: string; path: string; type: string; id: string }> {
  const props = (asObjectSchema(asObjectSchema(schema)?.properties) ?? {}) as Record<string, JsonSchema>;
  const obj = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const usable = (x: unknown): x is string => typeof x === "string" && x !== "" && !placeholders.isDynamic(x);
  const out: Array<{ key: string; path: string; type: string; id: string }> = [];
  for (const [key, sub] of Object.entries(props)) {
    const v = obj[key];
    const p = path ? `${path}.${key}` : key;
    const top = path ? path.split(".")[0]! : key;
    const one = resourceHintOf(sub);
    if (one && usable(v)) out.push({ key: top, path: p, type: one, id: v });
    const items = resourceHintOf(asObjectSchema(sub)?.items as JsonSchema);
    if (items && Array.isArray(v)) v.forEach((x, i) => usable(x) && out.push({ key: top, path: `${p}.${i}`, type: items, id: x }));
    if (depth > 1 && v && typeof v === "object" && !Array.isArray(v)) {
      const s = asObjectSchema(sub);
      const target = s?.properties ? s : objectSchemaBranch(s);
      if (target) out.push(...hintedIdsDeep(target, v, placeholders, depth - 1, p).map((h) => ({ ...h, key: top })));
    }
  }
  return out;
}

/** The object branch of `anyOf` / `oneOf` (the first one with `properties`). */
function objectSchemaBranch(s: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!s) return null;
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches)) for (const b of branches) if (asObjectSchema(b)?.properties) return asObjectSchema(b);
  }
  return null;
}

/** Resource types any input property of the schema points to (the read scopes the pickers need). */
export function hintedTypes(schema: JsonSchema | undefined, out = new Set<string>()): Set<string> {
  const s = asObjectSchema(schema);
  if (!s) return out;
  const h = resourceHintOf(s);
  if (h) out.add(h);
  for (const sub of Object.values(asObjectSchema(s.properties) ?? {})) hintedTypes(sub as JsonSchema, out);
  if (s.items) hintedTypes(s.items as JsonSchema, out);
  for (const key of ["anyOf", "oneOf", "allOf"] as const) if (Array.isArray(s[key])) for (const b of s[key] as JsonSchema[]) hintedTypes(b, out);
  if (asObjectSchema(s.additionalProperties)) hintedTypes(s.additionalProperties as JsonSchema, out);
  return out;
}

// ---------------------------------------------------------------------------
// Forms: property order, navigation (KanbanWorks' builder, TableWorks' editor)
// ---------------------------------------------------------------------------

/**
 * Properties of an object schema in form order: the `required` ones first, in the order of the `required` array (an
 * array keeps its order even where a store – Postgres jsonb – reorders object keys), then the others in schema order.
 */
export function orderedProperties(schema: JsonSchema | undefined): Array<[string, JsonSchema, boolean]> {
  const s = asObjectSchema(schema) ?? {};
  const props = (asObjectSchema(s.properties) ?? {}) as Record<string, JsonSchema>;
  const req = [...new Set((Array.isArray(s.required) ? (s.required as unknown[]) : []).filter((k): k is string => typeof k === "string" && k in props))];
  return [
    ...req.map((k) => [k, props[k]!, true] as [string, JsonSchema, boolean]),
    ...Object.entries(props)
      .filter(([k]) => !req.includes(k))
      .map(([k, v]) => [k, v, false] as [string, JsonSchema, boolean]),
  ];
}

/** `/a/b/0` → `a.b.0` (field-error keys of a form). */
export const pointerToDots = (p: string) =>
  p
    .split("/")
    .slice(1)
    .map((x) => x.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");

/** The JSON types a schema accepts (through anyOf / oneOf); empty = anything. */
export function schemaTypes(schema: JsonSchema | undefined): string[] {
  const s = asObjectSchema(schema);
  if (!s) return [];
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = s[key];
    if (Array.isArray(branches)) return [...new Set(branches.flatMap((b) => schemaTypes(b as JsonSchema)))];
  }
  if (s.const !== undefined) return [typeOfValue(s.const)];
  if (Array.isArray(s.enum)) return [...new Set(s.enum.map(typeOfValue))];
  if (Array.isArray(s.type)) return s.type as string[];
  return typeof s.type === "string" ? [s.type] : [];
}

/** The sub-schema at a JSON Pointer of the VALUE (properties / items, through anyOf / oneOf branches that have it). */
export function schemaAt(schema: JsonSchema | undefined, pointer: string): JsonSchema | undefined {
  if (pointer === "") return schema;
  const parts = pointer
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: JsonSchema | undefined = schema;
  for (const part of parts) {
    const s = asObjectSchema(current);
    if (!s) return undefined;
    const props = asObjectSchema(s.properties);
    if (props && part in props) {
      current = props[part] as JsonSchema;
      continue;
    }
    if (s.items !== undefined && /^\d+$/.test(part)) {
      current = s.items as JsonSchema;
      continue;
    }
    let found: JsonSchema | undefined;
    for (const key of ["anyOf", "oneOf"] as const) {
      const branches = s[key];
      if (!Array.isArray(branches)) continue;
      for (const b of branches) {
        const sub = schemaAt(b as JsonSchema, pointerPart(part));
        if (sub !== undefined) {
          found = sub;
          break;
        }
      }
      if (found !== undefined) break;
    }
    if (found === undefined) return undefined;
    current = found;
  }
  return current;
}

/** Calls `fn` for every string leaf of a JSON value with its JSON Pointer. */
export function forEachStringLeaf(value: unknown, fn: (text: string, pointer: string) => void, pointer = ""): void {
  if (typeof value === "string") fn(value, pointer);
  else if (Array.isArray(value)) value.forEach((v, i) => forEachStringLeaf(v, fn, pointer + pointerPart(i)));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) forEachStringLeaf(v, fn, pointer + pointerPart(k));
}

/** Top-level properties of an object schema: key, title (or description), schema – the rows of a generated form. */
export function schemaProperties(schema: JsonSchema | undefined): Array<{ key: string; label: string | null; schema: JsonSchema }> {
  const props = asObjectSchema(asObjectSchema(schema)?.properties);
  if (!props) return [];
  return Object.entries(props).map(([key, sub]) => {
    const s = asObjectSchema(sub as JsonSchema) ?? {};
    const label = typeof s.title === "string" && s.title.trim() ? s.title : typeof s.description === "string" && s.description.trim() ? s.description : null;
    return { key, label, schema: sub as JsonSchema };
  });
}

export * from "./keys-from";
