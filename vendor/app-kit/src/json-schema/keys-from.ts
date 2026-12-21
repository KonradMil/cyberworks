/**
 * Contract §4 hints next to `x-mikroapps-resource` (from FormWorks' `lib/keys-from.ts`): the KEYS of an object
 * property of an action input – or the allowed VALUES of a string property – come from another object picked in the
 * same input.
 *
 * ```json
 * "fields": {
 *   "type": "object", "additionalProperties": { … },
 *   "x-mikroapps-keys-from": {
 *     "property": "tableId",               // sibling input property with the object's id (it carries x-mikroapps-resource)
 *     "path": "fields[].id",               // in that object (GET /{collection}/{id}): the list and the key of each entry
 *     "labelPath": "fields[].name",        // optional: what a person sees
 *     "schemaPath": "fields[].valueSchema",// optional: JSON Schema of the value under that key
 *     "filterPath": "fields[].editable"    // optional: only entries where this is true
 *   }
 * }
 * "keyFieldId": { "type": "string", "x-mikroapps-values-from": { "property": "tableId", "path": "fields[].id", … } }
 * ```
 *
 * Purely a hint (validation is unchanged): editors offer the keys of the picked object instead of a raw text field,
 * and an assistant knows where to look them up. Paths are deliberately tiny: `<list>[].<field>`, the same list in all
 * of them. Pure – used by rule editors (client) and by the server code that reads the object.
 */
export interface KeysFrom {
  property: string;
  path: string;
  labelPath?: string;
  schemaPath?: string;
  filterPath?: string;
}

export interface KeyEntry {
  key: string;
  label: string;
  schema?: Record<string, unknown>;
}

export const KEYS_FROM = "x-mikroapps-keys-from";
export const VALUES_FROM = "x-mikroapps-values-from";

const PATH_RE = /^([A-Za-z_][A-Za-z0-9_]{0,63})\[\]\.([A-Za-z_][A-Za-z0-9_]{0,63})$/;
const PROPERTY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** At most this many entries are read from the picked object's list. */
export const MAX_KEY_ENTRIES = 500;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The hint of a property schema (`keys` for object properties, `values` for string ones), or null when absent / malformed. */
export function keysFromOf(schema: unknown, kind: "keys" | "values" = "keys"): KeysFrom | null {
  if (!isRecord(schema)) return null;
  return parseKeysFrom(schema[kind === "keys" ? KEYS_FROM : VALUES_FROM]);
}

export function parseKeysFrom(raw: unknown): KeysFrom | null {
  if (!isRecord(raw) || typeof raw.property !== "string" || typeof raw.path !== "string") return null;
  if (!PROPERTY_RE.test(raw.property)) return null;
  const main = PATH_RE.exec(raw.path);
  if (!main) return null;
  const out: KeysFrom = { property: raw.property, path: raw.path };
  for (const k of ["labelPath", "schemaPath", "filterPath"] as const) {
    const v = raw[k];
    if (v === undefined) continue;
    const m = typeof v === "string" ? PATH_RE.exec(v) : null;
    // Every path walks the same list.
    if (!m || m[1] !== main[1]) return null;
    out[k] = v as string;
  }
  return out;
}

const field = (path: string) => PATH_RE.exec(path)![2]!;

/** The entries of `object` named by the hint, in the object's order (duplicates and non-string keys skipped). */
export function extractKeys(object: unknown, spec: KeysFrom): KeyEntry[] {
  if (!isRecord(object)) return [];
  const list = object[PATH_RE.exec(spec.path)![1]!];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: KeyEntry[] = [];
  for (const e of list.slice(0, MAX_KEY_ENTRIES)) {
    if (!isRecord(e)) continue;
    const key = e[field(spec.path)];
    if (typeof key !== "string" || key === "" || seen.has(key)) continue;
    if (spec.filterPath && e[field(spec.filterPath)] !== true) continue;
    seen.add(key);
    const label = spec.labelPath ? e[field(spec.labelPath)] : undefined;
    const schema = spec.schemaPath ? e[field(spec.schemaPath)] : undefined;
    out.push({ key, label: typeof label === "string" && label.trim() ? label : key, ...(isRecord(schema) ? { schema } : {}) });
  }
  return out;
}

/** Every keys-from / values-from hint in an object schema's top-level properties, by property name. */
export function keysFromHints(schema: unknown): Array<{ property: string; kind: "keys" | "values"; spec: KeysFrom }> {
  const props = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
  const out: Array<{ property: string; kind: "keys" | "values"; spec: KeysFrom }> = [];
  for (const [property, sub] of Object.entries(props)) {
    for (const kind of ["keys", "values"] as const) {
      const spec = keysFromOf(sub, kind);
      if (spec) out.push({ property, kind, spec });
    }
  }
  return out;
}
