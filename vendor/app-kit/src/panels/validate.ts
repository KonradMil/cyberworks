/**
 * Checking a panel definition against the HOST app (its panel extension points) and the company's catalogue of apps
 * (contract §5a.1) – strictly on write (`validatePanelDefinition`), as a list of problems for a stored panel
 * (`panelProblems`: an app disabled since, a removed resource type or action – the panel degrades, it never breaks).
 *
 * The catalogue types are structural (the manifest shapes of contract §4), so this stays free of app imports.
 */
import { panelDefinitionSchema, parsePanelRef, type PanelDefinition } from "./definition";

export interface CatalogResourceLike {
  type: string;
  name: string;
  collection?: string;
  title?: string;
  readScope?: string;
  operations?: string[];
  filters?: unknown;
  /** Extra `search` parameters narrowing this type's hits (contract §3.4), same item shape as `filters`. */
  searchFilters?: unknown;
  schema?: unknown;
}

export interface CatalogActionLike {
  name: string;
  title?: string;
  scope?: string;
  resource?: string;
  input?: unknown;
  effect?: string;
}

export interface CatalogAppLike {
  app: string;
  name: string;
  apiBase: string;
  scopes: Array<{ name: string; access: string }>;
  resources: CatalogResourceLike[];
  actions: CatalogActionLike[];
}

export interface HostContext {
  /** The host app's key: a panel shows objects of OTHER apps. */
  self: string;
  /** Targets of the host's `panel` extension points. */
  placements: readonly string[];
  /** Scopes of other apps the host may request (manifest `requires`). */
  requires: readonly string[];
}

export type PanelProblem =
  /** The source app is not enabled for the company (or the catalogue lacks it): nothing to show. */
  | { code: "app_disabled"; app: string }
  /** The app no longer has the resource type, or the host may not read it (read scope not in `requires`, no `get`). */
  | { code: "source_unreadable"; type: string }
  /** The scope's container type cannot be read: the panel still lists objects, the scope is checked on them. */
  | { code: "scope_unreadable"; type: string }
  /** The create action is gone or not allowed to the host: "add new" is not offered. */
  | { code: "create_unavailable"; action: string };

const operationsOf = (r: CatalogResourceLike) => r.operations ?? ["list", "get", "resolve", "search"];

export function findResource(catalog: readonly CatalogAppLike[], type: string): { app: CatalogAppLike; resource: CatalogResourceLike } | null {
  const appKey = type.split(".")[0]!;
  const app = catalog.find((a) => a.app === appKey);
  const resource = app?.resources.find((r) => r.type === type);
  return app && resource ? { app, resource } : null;
}

/** The resource can be fetched object by object with a token the host can get (`GET /{collection}/{id}`). */
export function isReadable(r: CatalogResourceLike | undefined, requires: readonly string[]): r is CatalogResourceLike & { collection: string; readScope: string } {
  return !!r && !!r.collection && !!r.readScope && requires.includes(r.readScope) && operationsOf(r).includes("get");
}

export const canSearch = (r: CatalogResourceLike) => operationsOf(r).includes("search");

const filterItems = (v: unknown): Array<Record<string, unknown> & { name: string }> =>
  Array.isArray(v) ? v.filter((f): f is Record<string, unknown> & { name: string } => typeof f === "object" && f !== null && typeof (f as { name?: unknown }).name === "string") : [];

/**
 * How many values a repeatable list filter takes (contract §3.2: `"repeatable": true, "maxValues"`), null when the
 * resource does not declare it as repeatable. The conventional `id` filter is "get many".
 */
export function repeatableFilterMax(r: CatalogResourceLike, name: string): number | null {
  const f = filterItems(r.filters).find((x) => x.name === name);
  if (!f || f.repeatable !== true) return null;
  return typeof f.maxValues === "number" && Number.isInteger(f.maxValues) && f.maxValues >= 1 ? f.maxValues : 1;
}

/** Does `search` take this parameter for the resource's type (manifest `searchFilters`, contract §3.4)? */
export const hasSearchFilter = (r: CatalogResourceLike, name: string) => filterItems(r.searchFilters).some((x) => x.name === name);
export const canList = (r: CatalogResourceLike) => operationsOf(r).includes("list");

/** The create action of a definition, if the host may call it (scope in `requires`, returns the source type). */
export function createActionOf(def: PanelDefinition, catalog: readonly CatalogAppLike[], requires: readonly string[]): CatalogActionLike | null {
  const name = def.actions.create?.action;
  if (!name) return null;
  const app = catalog.find((a) => a.app === def.source.app);
  const action = app?.actions.find((a) => a.name === name);
  if (!action || !action.scope || !requires.includes(action.scope) || action.resource !== def.source.type) return null;
  return action;
}

/** Create actions the host could offer for a source type (editors). */
export function createActionsFor(app: CatalogAppLike, type: string, requires: readonly string[]): CatalogActionLike[] {
  return app.actions.filter((a) => a.resource === type && !!a.scope && requires.includes(a.scope) && /\.create$/.test(a.name));
}

/** The resource type of a scope's container (`mikroapps://tableworks/table/…` → `tableworks.table`). */
export function scopeTypeOf(def: PanelDefinition): string | null {
  const p = def.source.scope ? parsePanelRef(def.source.scope.ref) : null;
  return p ? `${p.app}.${p.name}` : null;
}

/** What is wrong with a (stored) panel in this company right now. Empty = everything works. */
export function panelProblems(def: PanelDefinition, catalog: readonly CatalogAppLike[], requires: readonly string[]): PanelProblem[] {
  const app = catalog.find((a) => a.app === def.source.app);
  if (!app) return [{ code: "app_disabled", app: def.source.app }];
  const out: PanelProblem[] = [];
  if (!isReadable(app.resources.find((r) => r.type === def.source.type), requires)) out.push({ code: "source_unreadable", type: def.source.type });
  const scopeType = scopeTypeOf(def);
  if (scopeType && !isReadable(app.resources.find((r) => r.type === scopeType), requires)) out.push({ code: "scope_unreadable", type: scopeType });
  if (def.actions.create && !createActionOf(def, catalog, requires)) out.push({ code: "create_unavailable", action: def.actions.create.action });
  return out;
}

export type ValidationResult = { ok: true; definition: PanelDefinition } | { ok: false; errors: string[] };

/**
 * Strict check of an incoming definition: the format, the host's placements, and – when the catalogue is given –
 * that the source app is enabled, its type readable, the scope's container of the same app and the create action
 * callable. Errors are `"/json/pointer: message"` (English, for developers and assistants).
 */
export function validatePanelDefinition(input: unknown, host: HostContext, catalog?: readonly CatalogAppLike[] | null): ValidationResult {
  const parsed = panelDefinitionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `/${i.path.join("/")}: ${i.message}`) };
  const def = parsed.data;
  const errors: string[] = [];
  if (!host.placements.includes(def.placement)) errors.push(`/placement: not a panel extension point of ${host.self} (${host.placements.join(", ")})`);
  if (def.source.app === host.self) errors.push(`/source/app: a panel shows objects of another app`);
  if (catalog) {
    for (const p of panelProblems(def, catalog, host.requires)) {
      if (p.code === "app_disabled") errors.push(`/source/app: ${p.app} is not enabled for the company`);
      if (p.code === "source_unreadable") errors.push(`/source/type: ${p.type} cannot be read by ${host.self}`);
      if (p.code === "scope_unreadable") errors.push(`/source/scope/ref: ${p.type} cannot be read by ${host.self}`);
      if (p.code === "create_unavailable") errors.push(`/actions/create/action: ${p.action} is not an action of ${def.source.app} creating ${def.source.type} that ${host.self} may call`);
    }
    if (def.actions.link) {
      const found = findResource(catalog, def.source.type);
      if (found && !canSearch(found.resource)) errors.push(`/actions/link: ${def.source.type} cannot be searched – set "link": false`);
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, definition: def };
}
