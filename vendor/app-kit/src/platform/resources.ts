/**
 * The shape every platform resource implements (contract §3.1–3.4). The kit's handlers, the manifest and the action
 * pipeline are generic over it; the app implements `list` / `get` / `summaries` / `search` with its own queries and
 * rights. `C` is the app's request context (built by its `createContext` – typically the principal plus a
 * tenant-scoped database handle).
 */
import { z } from "zod";
import { manifestFilter, type CursorKey, type FilterDef, type ListQuery } from "./listing";
import type { ManifestResource, ResourceOperation } from "./manifest";
import { formatRef, typeOf } from "./refs";

export interface Listed {
  data: Record<string, unknown>;
  key: CursorKey;
}

/** Display text for link chips and pickers (contract §3.4). Polish, dates in the company's zone – never parsed. */
export interface Summary {
  ref: string;
  type: string;
  title: string;
  subtitle: string | null;
  status: string | null;
  url: string;
  updatedAt: string;
}

export interface ResourceDef<C> {
  /** Singular, used in refs and types: `booking`. */
  name: string;
  /** Plural path segment: `bookings`. */
  collection: string;
  /** Polish, user-facing. */
  title: string;
  readScope: string;
  /**
   * Further scopes that ALSO read this resource (SignWorks: `signworks:automations:read` next to the extensions read
   * scope; KanbanWorks `alsoReadWith`). Not published – the manifest names `readScope` only.
   */
  alsoReadableWith?: readonly string[];
  personalData: boolean;
  filters: readonly FilterDef[];
  /** Extra `/search` parameters narrowing this type's hits (contract §3.4 `searchFilters`). */
  searchFilters?: readonly FilterDef[];
  /** Object schema – published in the manifest as JSON Schema. */
  schema: z.ZodType;
  /** Return up to `q.limit` rows after the cursor (the handler asks for one extra to know whether there is more). */
  list(ctx: C, q: ListQuery): Promise<Listed[]>;
  /** `id` is lower-cased by the handler; null = not found for this principal. */
  get(ctx: C, id: string): Promise<Record<string, unknown> | null>;
  /** Summaries keyed by (lower-case) id; missing = not found for this principal. */
  summaries(ctx: C, ids: string[]): Promise<Map<string, Summary>>;
  /** Omitted = the type is not searchable (manifest `operations` without `search`; absent from `/search`). */
  search?(ctx: C, q: string, limit: number, filters: Record<string, string>): Promise<Summary[]>;
}

/** May these scopes read the resource (its `readScope` or one of `alsoReadableWith`)? */
export const readableWith = (scopes: ReadonlySet<string>, r: { readScope: string; alsoReadableWith?: readonly string[] }) =>
  scopes.has(r.readScope) || (r.alsoReadableWith ?? []).some((s) => scopes.has(s));

/**
 * The omission rule (§3.1, §3.7): fields guarded by another scope are OMITTED – not null – when the token lacks it.
 *
 *   reduceObject(obj, principal.scopes, { customer: S.customersRead, customFields: S.customersRead })
 */
export function reduceObject<T extends Record<string, unknown>>(obj: T, scopes: ReadonlySet<string>, guards: Partial<Record<keyof T, string | readonly string[]>>): Partial<T> {
  const out: Record<string, unknown> = { ...obj };
  for (const [field, scope] of Object.entries(guards) as Array<[string, string | readonly string[]]>) {
    const any = typeof scope === "string" ? [scope] : scope;
    if (!any.some((s) => scopes.has(s))) delete out[field];
  }
  return out as Partial<T>;
}

/** Manifest `operations` of a resource (contract §4). */
export const operationsOf = (r: Pick<ResourceDef<unknown>, "search">): ResourceOperation[] =>
  r.search ? ["list", "get", "resolve", "search"] : ["list", "get", "resolve"];

/** Manifest `resources` item of a resource definition. */
export function manifestResource<C>(app: string, r: ResourceDef<C>): ManifestResource {
  return {
    type: typeOf(app, r.name),
    name: r.name,
    collection: r.collection,
    title: r.title,
    readScope: r.readScope,
    personalData: r.personalData,
    operations: operationsOf(r),
    filters: r.filters.map(manifestFilter),
    ...(r.searchFilters?.length ? { searchFilters: r.searchFilters.map(manifestFilter) } : {}),
    schema: z.toJSONSchema(r.schema, { io: "output" }) as Record<string, unknown>,
  };
}

export const ENVELOPE_FIELDS = ["ref", "type", "id", "url", "createdAt", "updatedAt"] as const;

/** Zod shape of the §3.1 envelope fields every object starts with (spread into the resource's object schema). */
export const objectEnvelopeSchema = (app: string, name: string) => ({
  ref: z.string(),
  type: z.literal(typeOf(app, name)),
  id: z.uuid(),
  url: z.url(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** The §3.1 envelope of one row; `url` = the object's page in the app's panel. */
export function objectEnvelope(
  app: string,
  appUrl: string,
  name: string,
  panelPath: string,
  row: { id: string; createdAt: Date; updatedAt: Date },
) {
  return {
    ref: formatRef(app, name, row.id),
    type: typeOf(app, name),
    id: row.id,
    url: `${appUrl}${panelPath}`,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Only the envelope fields of an object (a result without the read scope, §3.5). */
export function envelopeOnly(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(ENVELOPE_FIELDS.map((k) => [k, obj[k]]));
}

/** A reference to another object inside an object: `{ ref, id, …display fields }`, never a bare id (§3.1). */
export const refSchema = (extra: z.ZodRawShape = {}) => z.object({ ref: z.string(), id: z.uuid(), ...extra });

// ---------------------------------------------------------------------------
// §3.8 automations resource and §3.7 custom field definitions – the shared shapes
// ---------------------------------------------------------------------------

export const AUTOMATION_OUTCOMES = ["succeeded", "failed", "skipped", "running"] as const;

/**
 * Fields every `{app}.automation` object carries (§3.8) – spread into the resource schema next to the envelope.
 * `nextRun`: the next planned run of a scheduled rule (null otherwise); apps add their own fields.
 */
export const automationOverviewSchema = () => ({
  name: z.string(),
  enabled: z.boolean(),
  triggerSummary: z.string(),
  lastRun: z.object({ at: z.iso.datetime(), outcome: z.string() }).nullable(),
  nextRun: z.iso.datetime().nullable().optional(),
});

export interface AutomationOverview {
  name: string;
  enabled: boolean;
  /** Polish display text. */
  triggerSummary: string;
  lastRun: { at: string; outcome: string } | null;
  nextRun?: string | null;
}

export function automationOverview(o: { name: string; enabled: boolean; triggerSummary: string; lastRunAt?: Date | null; lastOutcome?: string | null; nextRunAt?: Date | null; scheduled?: boolean }): AutomationOverview {
  return {
    name: o.name,
    enabled: o.enabled,
    triggerSummary: o.triggerSummary,
    lastRun: o.lastRunAt ? { at: o.lastRunAt.toISOString(), outcome: o.lastOutcome ?? "running" } : null,
    ...(o.scheduled || o.nextRunAt !== undefined ? { nextRun: o.nextRunAt ? o.nextRunAt.toISOString() : null } : {}),
  };
}

export const CUSTOM_FIELD_TYPES = ["text", "long_text", "number", "checkbox", "date", "single_select", "multi_select", "email", "phone", "url"] as const;

/** One item of `GET /custom-fields?target=…` (§3.7). Consumers ignore types they do not know. */
export const customFieldDefinitionSchema = () =>
  z.object({
    key: z.string(),
    label: z.string(),
    description: z.string().nullable(),
    type: z.string(),
    required: z.boolean(),
    position: z.number().int(),
    options: z.array(z.object({ id: z.string(), label: z.string(), archived: z.boolean() })).optional(),
    updatedAt: z.iso.datetime(),
  });

/** A `custom_fields` extension point (§3.7, §4), incl. the `definitions` and container `scope` variants. */
export function customFieldsExtensionPoint(o: { target: string; name: string; title: string; definitions?: string; scope?: string }) {
  return { kind: "custom_fields" as const, ...o };
}

/** Escapes `%`, `_` and `\` for a `LIKE … ESCAPE '\'` pattern. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** `%q%` for a contains search. */
export const containsPattern = (q: string) => `%${escapeLike(q.trim())}%`;

/** Common filter value schemas. */
export const booleanParam = z.enum(["true", "false"]);
export const uuidParam = z.uuid();
export const instantParam = z.iso.datetime({ offset: true });
