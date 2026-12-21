/**
 * Source adapters: how a panel learns the shape of another app's objects from public API shapes only.
 *
 * - SCOPES (containers): a property of the source object holding a reference `{ ref, id, … }` whose name is another
 *   resource of the same app (`table` of `tableworks.record` → `tableworks.table`, `board` of `kanbanworks.card` →
 *   `kanbanworks.board`). The list filter `{property}Id` (`tableId`, `boardId`), when the app declares it, lists the
 *   objects of one container (samples for the column picker).
 * - CONTAINER FIELDS: a container that carries field definitions `fields: [{ id, name, type, options }]` while its
 *   objects carry `values: { <field id>: value }` (TableWorks tables and records) gives named columns
 *   (`values.<field id>`) and the "add new" form; the create action then takes `{ {property}Id, fields }`.
 * - Otherwise the form comes from the create action's input JSON Schema (scalar properties only).
 *
 * Pure: no I/O, no app imports.
 */
import type { ColumnFormat } from "./definition";
import type { CatalogActionLike, CatalogAppLike, CatalogResourceLike } from "./validate";
import { isReadable } from "./validate";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

export interface ScopeCandidate {
  /** Property of the source object (`table`). */
  property: string;
  /** Container resource (`tableworks.table`). */
  type: string;
  collection: string;
  title: string | null;
  /** List filter selecting one container's objects (`tableId`), if the app declares it. */
  filter: string | null;
  /** The container's schema has `fields` (field definitions → named columns and the "add new" form). */
  providesFields: boolean;
  /** The container itself sits in another container of the app (a table in a base) – the more specific scope. */
  nested: boolean;
}

function schemaProperties(schema: unknown): Record<string, unknown> {
  return isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
}

function filterNames(r: CatalogResourceLike): string[] {
  return Array.isArray(r.filters) ? r.filters.filter((f): f is { name: string } => isRecord(f) && typeof f.name === "string").map((f) => f.name) : [];
}

const isRefProperty = (propSchema: unknown) => isRecord(propSchema) && "ref" in schemaProperties(propSchema);

/**
 * Properties of `type` that point at a readable, listable container resource of the same app, MOST SPECIFIC FIRST
 * – never in the schema's key order (a manifest stored as jsonb comes back with its keys reordered). Rank: the
 * container carries field definitions, then it sits in another container itself (a table in a base), then the
 * resource has a list filter for it; ties by property name.
 */
export function scopeCandidates(app: CatalogAppLike, type: string, requires: readonly string[]): ScopeCandidate[] {
  const resource = app.resources.find((r) => r.type === type);
  if (!resource) return [];
  const props = schemaProperties(resource.schema);
  const out: ScopeCandidate[] = [];
  for (const [property, propSchema] of Object.entries(props)) {
    const container = app.resources.find((r) => r.name === property && r.type !== type);
    if (!isRefProperty(propSchema) || !container || !isReadable(container, requires)) continue;
    if (!(container.operations ?? ["list"]).includes("list")) continue;
    const filter = `${property}Id`;
    const own = schemaProperties(container.schema);
    out.push({
      property,
      type: container.type,
      collection: container.collection,
      title: container.title ?? null,
      filter: filterNames(resource).includes(filter) ? filter : null,
      providesFields: "fields" in own,
      nested: Object.entries(own).some(([k, v]) => isRefProperty(v) && app.resources.some((r) => r.name === k && r.type !== container.type && r.type !== type)),
    });
  }
  const rank = (c: ScopeCandidate) => (c.providesFields ? 4 : 0) + (c.nested ? 2 : 0) + (c.filter ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a) || a.property.localeCompare(b.property));
}

/**
 * A person-facing label for a column path of a resource: the `title` the app's JSON Schema gives the property (nested
 * paths joined with " · "), else the title of the app's resource named like the root property (`table` → "Tabela",
 * `list.name` → "Lista"), else the host's default for well-known names (`updatedAt`), else null.
 */
export function pathLabel(app: CatalogAppLike, resource: CatalogResourceLike, path: string, defaults: Readonly<Record<string, string>> = {}): string | null {
  const segs = path.split(".");
  const titles: string[] = [];
  let props = schemaProperties(resource.schema);
  for (const seg of segs) {
    const p = props[seg];
    if (!isRecord(p) || typeof p.title !== "string" || !p.title.trim()) break;
    titles.push(p.title.trim());
    props = schemaProperties(p);
  }
  // `list.name` is "the list" for a person: the name segment adds nothing.
  const nameOfRoot = segs.length === 2 && (segs[1] === "name" || segs[1] === "title");
  if (titles.length === segs.length) return titles.join(" · ");
  if (nameOfRoot && titles.length === 1) return titles[0]!;
  const named = app.resources.find((r) => r.name === segs[0] && r.type !== resource.type)?.title;
  if (named && (segs.length === 1 || nameOfRoot)) return named;
  return defaults[path] ?? null;
}

/** Display name of a container object (`name`, then `title`). */
export function containerName(obj: unknown): string | null {
  if (!isRecord(obj)) return null;
  for (const k of ["name", "title"]) if (typeof obj[k] === "string" && (obj[k] as string).trim()) return (obj[k] as string).trim();
  return null;
}

/** Secondary text of a container (`base.name` of a TableWorks table, `board.name` of a list). */
export function containerParentName(obj: unknown): string | null {
  if (!isRecord(obj)) return null;
  for (const [, v] of Object.entries(obj)) if (isRecord(v) && typeof v.ref === "string" && typeof v.name === "string") return v.name;
  return null;
}

// ---------------------------------------------------------------------------
// Container fields
// ---------------------------------------------------------------------------

export interface ContainerField {
  id: string;
  name: string;
  type: string;
  primary: boolean;
  /** Select choices `{ id, name }` (TableWorks `options.choices`). */
  choices: Array<{ id: string; name: string }>;
  /** The token's principal may write it (`editable` of the field); null = the app does not say. */
  editable: boolean | null;
}

/** Field definitions carried by a container object; null when it has none. */
export function containerFields(container: unknown): ContainerField[] | null {
  if (!isRecord(container) || !Array.isArray(container.fields)) return null;
  const out: ContainerField[] = [];
  for (const f of container.fields) {
    if (!isRecord(f) || typeof f.id !== "string" || typeof f.name !== "string" || typeof f.type !== "string") continue;
    const opts = isRecord(f.options) ? f.options : {};
    const choices = Array.isArray(opts.choices)
      ? opts.choices.filter((c): c is { id: string; name: string } => isRecord(c) && typeof c.id === "string" && typeof c.name === "string").map((c) => ({ id: c.id, name: c.name }))
      : [];
    out.push({ id: f.id, name: f.name, type: f.type, primary: f.primary === true, choices, editable: typeof f.editable === "boolean" ? f.editable : null });
  }
  return out;
}

/**
 * May the token's principal create objects in this container? Read from the container's capability flag
 * `canCreate<Collection>` (`canCreateRecords` of a TableWorks table for `records`, `canCreateCards` of a board for
 * `cards`) or a plain `canCreate`; null when the app does not say (then only trying tells).
 */
export function containerCanCreate(container: unknown, collection: string): boolean | null {
  if (!isRecord(container)) return null;
  const flag = `canCreate${collection.split(/[_-]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")}`;
  for (const k of [flag, "canCreate"]) if (typeof container[k] === "boolean") return container[k] as boolean;
  return null;
}

/** Column format for a field type (TableWorks names; unknown types: `auto`). */
export function formatForFieldType(type: string): ColumnFormat {
  switch (type) {
    case "number":
    case "currency":
    case "rating":
    case "duration":
    case "autonumber":
    case "count":
      return "number";
    case "percent":
      return "percent";
    case "checkbox":
      return "boolean";
    case "createdTime":
    case "lastModifiedTime":
      return "datetime";
    case "date":
      return "auto";
    default:
      return "auto";
  }
}

export const VALUES_PREFIX = "values.";

/** Field id of a `values.<id>` path; null for other paths. */
export const fieldIdOfPath = (path: string) => (path.startsWith(VALUES_PREFIX) && !path.slice(VALUES_PREFIX.length).includes(".") ? path.slice(VALUES_PREFIX.length) : null);

// ---------------------------------------------------------------------------
// "Add new" forms
// ---------------------------------------------------------------------------

export type FormFieldKind = "text" | "long_text" | "email" | "url" | "phone" | "number" | "percent" | "checkbox" | "date" | "select" | "multi_select";

export interface FormField {
  /** Field id (container fields) or input property. */
  key: string;
  label: string;
  kind: FormFieldKind;
  required: boolean;
  options: Array<{ id: string; label: string }>;
  description: string | null;
}

export type FormAdapter =
  /** `{ [scopeKey]: <container id>, fields: { <field id>: value } }` (TableWorks `tableworks.record.create`). */
  | { kind: "container_fields"; scopeKey: string; scopeId: string }
  /** The action's own scalar properties; `fixed` are filled in by the panel (the container id), not shown. */
  | { kind: "input_schema"; fixed: Record<string, string> };

export interface CreateForm {
  adapter: FormAdapter;
  fields: FormField[];
}

const CONTAINER_KINDS: Record<string, FormFieldKind> = {
  singleLineText: "text",
  longText: "long_text",
  email: "email",
  url: "url",
  phone: "phone",
  number: "number",
  currency: "number",
  rating: "number",
  percent: "percent",
  checkbox: "checkbox",
  date: "date",
  singleSelect: "select",
  multipleSelect: "multi_select",
};

/** Max fields in a generated form (the rest is filled in in the other app). */
export const FORM_FIELDS_MAX = 12;

/**
 * The form for creating an object of the panel's source, or null when the action cannot be filled in from a form
 * (a required input property the form cannot represent).
 */
export function createFormFor(opts: { action: CatalogActionLike; scope: { property: string; id: string } | null; container: unknown }): CreateForm | null {
  const props = schemaProperties(opts.action.input);
  const required = new Set(isRecord(opts.action.input) && Array.isArray(opts.action.input.required) ? opts.action.input.required.filter((x): x is string => typeof x === "string") : []);
  const fields = containerFields(opts.container);
  const scopeKey = opts.scope ? `${opts.scope.property}Id` : null;

  if (opts.scope && fields && scopeKey && scopeKey in props && "fields" in props) {
    const others = [...required].filter((k) => k !== scopeKey && k !== "fields");
    if (others.length > 0) return null;
    const form = fields
      // Fields the person may not write (`editable: false`) are left to the other app.
      .filter((f) => CONTAINER_KINDS[f.type] && f.editable !== false)
      // primary first (the record's title), then table order
      .sort((a, b) => Number(b.primary) - Number(a.primary))
      .slice(0, FORM_FIELDS_MAX)
      .map(
        (f): FormField => ({
          key: f.id,
          label: f.name,
          kind: CONTAINER_KINDS[f.type]!,
          required: false,
          options: f.choices.map((c) => ({ id: c.id, label: c.name })),
          description: null,
        }),
      );
    return { adapter: { kind: "container_fields", scopeKey, scopeId: opts.scope.id }, fields: form };
  }

  const fixed: Record<string, string> = {};
  if (opts.scope && scopeKey && scopeKey in props) fixed[scopeKey] = opts.scope.id;
  const form: FormField[] = [];
  for (const [key, raw] of Object.entries(props)) {
    if (key in fixed) continue;
    const s = isRecord(raw) ? raw : {};
    const isRequired = required.has(key);
    const kind = schemaKind(s);
    if (!kind || "x-mikroapps-resource" in s) {
      if (isRequired) return null;
      continue;
    }
    const options = Array.isArray(s.enum) ? s.enum.filter((x): x is string => typeof x === "string").map((x) => ({ id: x, label: x })) : [];
    form.push({
      key,
      label: typeof s.title === "string" ? s.title : key,
      kind,
      required: isRequired,
      options,
      description: typeof s.description === "string" ? s.description : null,
    });
  }
  return { adapter: { kind: "input_schema", fixed }, fields: form.slice(0, FORM_FIELDS_MAX) };
}

function schemaKind(s: Record<string, unknown>): FormFieldKind | null {
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  if (type === "string") {
    if (Array.isArray(s.enum)) return "select";
    if (s.format === "date") return "date";
    if (s.format === "email") return "email";
    if (s.format === "uri") return "url";
    return typeof s.maxLength === "number" && s.maxLength > 500 ? "long_text" : "text";
  }
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "checkbox";
  return null;
}

/** Raw form values as the browser sends them: strings, booleans, string lists. */
export type FormValues = Record<string, string | boolean | string[] | undefined>;

export type BuiltInput = { ok: true; input: Record<string, unknown> } | { ok: false; errors: Record<string, "required" | "number" | "date"> };

/** Form values → the action input. Empty values are left out (nothing to set). */
export function buildActionInput(form: CreateForm, values: FormValues): BuiltInput {
  const out: Record<string, unknown> = {};
  const errors: Record<string, "required" | "number" | "date"> = {};
  for (const f of form.fields) {
    const v = values[f.key];
    let value: unknown;
    if (f.kind === "checkbox") value = v === true || v === "true" ? true : undefined;
    else if (f.kind === "multi_select") {
      const ids = Array.isArray(v) ? v.filter((x) => f.options.some((o) => o.id === x)) : [];
      value = ids.length > 0 ? ids : undefined;
    } else {
      const s = typeof v === "string" ? v.trim() : "";
      if (!s) value = undefined;
      else if (f.kind === "number" || f.kind === "percent") {
        const n = Number(s.replace(/\s/g, "").replace(",", "."));
        if (!Number.isFinite(n)) {
          errors[f.key] = "number";
          continue;
        }
        value = f.kind === "percent" ? n / 100 : n;
      } else if (f.kind === "date") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
          errors[f.key] = "date";
          continue;
        }
        value = s;
      } else if (f.kind === "select") value = f.options.some((o) => o.id === s) ? s : undefined;
      else value = s;
    }
    if (value === undefined) {
      if (f.required) errors[f.key] = "required";
      continue;
    }
    out[f.key] = value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (form.adapter.kind === "container_fields") return { ok: true, input: { [form.adapter.scopeKey]: form.adapter.scopeId, fields: out } };
  return { ok: true, input: { ...form.adapter.fixed, ...out } };
}

/** `422 details` (JSON Pointers into the input, contract §3.5) → messages per form field; the rest under `""`. */
export function fieldErrorsFrom(form: CreateForm, details: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(details)) return out;
  for (const d of details) {
    if (!isRecord(d) || typeof d.path !== "string") continue;
    const message = typeof d.message === "string" ? d.message : "";
    const segs = d.path.split("/").slice(1);
    const key = form.adapter.kind === "container_fields" ? (segs[0] === "fields" ? segs[1] : undefined) : segs[0];
    const field = key ? form.fields.find((f) => f.key === key) : undefined;
    const slot = field ? field.key : "";
    out[slot] = out[slot] ? `${out[slot]} ${message}` : message;
  }
  return out;
}
