/**
 * Panels on a host app's object (extension point `panel`, contract §4): lists of LINKED objects of another app, shown
 * on the host object's page, with linking from a picker and "add new". Ported from Bookworks' `server/panels`; the
 * app supplies storage (stored panel definitions per placement), access rules and the viewer's identity.
 *
 * One page view (`loadObjectExtensions`):
 *   1. the object's panels (app storage) and – in parallel – the links section (platform/links);
 *   2. the object's links from the registry (ONE request shared with the links section) and the catalogue;
 *   3. per app of the panels, in parallel, under ONE timeout per app: a token on behalf of the person, the scope
 *      containers (`GET /tables/{id}`), then the linked objects of the panels' types (get-many or one GET each, at most
 *      `OBJECTS_PER_APP`);
 *   4. per panel: objects of its type that match its scope, sorted, with display values of its columns.
 * Objects shown in a panel are left out of the links section (`shownInPanels`); everything else stays there.
 * Nothing read from another app is cached: one person never sees what another person's token returned.
 */
import {
  buildActionInput,
  canSearch,
  containerCanCreate,
  containerFields,
  containerName,
  createActionOf,
  createFormFor,
  displayValue,
  fieldErrorsFrom,
  fieldIdOfPath,
  findResource,
  hasSearchFilter,
  isReadable,
  matchesScope,
  panelProblems,
  parsePanelRef,
  repeatableFilterMax,
  scopeTypeOf,
  sortObjects,
  titleOf,
  typeOfRef,
  type CreateForm,
  type DisplayValue,
  type FormField,
  type FormValues,
  type LinkedListDefinition,
  type PanelColumn,
} from "../../panels";
import { brandClass, isNamedError } from "../cross-graph";
import { createLinkService, LinksError, memoizeListLinks, type LinksView, type LinkSearchResult, type LinkServiceDeps, type LinkViewer, type ObjectAccess } from "../links/service";
import { searchApp, safeUrl, type AppApiCall } from "../portal/app-api";
import { AppApiError, PlatformCallError, PortalError } from "../portal/errors";
import type { CatalogApp, PortalLinkEntry } from "../portal/types";
import { parseRef } from "../refs";
import { getMany, getObject } from "./remote";

/** Linked objects read per app per page view; more are not shown (the panel says so). */
export const OBJECTS_PER_APP = 100;
const DEFAULT_PANEL_TIMEOUT_MS = 5_000;
const SEARCH_LIMIT = 25;
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{8,100}$/;

/** A stored panel as the app's storage returns it (a definition that no longer validates is `read.ok: false`). */
export interface StoredPanelLike {
  id: string;
  /** The placement = the host resource type (`bookworks.customer`). */
  placement: string;
  read: { ok: true; definition: LinkedListDefinition } | { ok: false };
}

export interface PanelServiceDeps<V extends LinkViewer> extends LinkServiceDeps<V> {
  /** Host resource types that show panels (the app's `panel` extension points). */
  placements: readonly string[];
  /** The app's panel storage (tenant-scoped by the viewer). `get` of an unknown id → null. */
  panels: {
    list(viewer: V, placement: string): Promise<StoredPanelLike[]>;
    get(viewer: V, id: string): Promise<StoredPanelLike | null>;
  };
  /** The company's time zone (display values). */
  timeZone(viewer: V): string;
  /** Default `pl-PL`. */
  locale?: string;
  /** Everything one app is asked for one page view (token included). Default 5 s. */
  panelTimeoutMs?: number;
  /** Prefix of the Idempotency-Key of "add new" (default `{app}-panel-`). */
  idempotencyPrefix?: string;
}

export type PanelsErrorCode =
  | "not_found"
  | "forbidden"
  | "invalid"
  | "not_visible"
  | "portal_unavailable"
  | "rate_limited"
  | "app_unavailable"
  | "no_access"
  | "scope_missing"
  | "create_unavailable"
  | "create_forbidden"
  | "form_unsupported"
  | "conflict";

export class PanelsError extends Error {
  constructor(
    readonly code: PanelsErrorCode,
    /** A message of the other app for the person (`userMessage`, contract §3.6), when it sent one. */
    readonly userMessage?: string,
  ) {
    super(code);
    this.name = "PanelsError";
  }
  static is(e: unknown): e is PanelsError {
    return e instanceof PanelsError || (isNamedError(e, "PanelsError") && "code" in (e as object));
  }
}
brandClass(PanelsError, "PanelsError");

export interface PanelRow {
  linkId: string;
  ref: string;
  /** null = the object has no title (shown as "untitled"). */
  title: string | null;
  url: string | null;
  cells: DisplayValue[];
}

/**
 * ready         rows (possibly none);
 * unavailable   the app or the portal did not answer in time;
 * no_access     the person has no access to that app;
 * scope_missing the container (table) was deleted or is not visible to the person;
 * not_readable  the app no longer offers the resource to this app (manifest changed).
 */
export type PanelState = "ready" | "unavailable" | "no_access" | "scope_missing" | "not_readable";

export interface PanelView {
  id: string;
  title: string;
  app: string;
  appName: string;
  typeTitle: string | null;
  scopeLabel: string | null;
  state: PanelState;
  columns: Array<{ label: string }>;
  rows: PanelRow[];
  /** Linked objects of the source type left unread (over `OBJECTS_PER_APP`). */
  truncated: boolean;
  limit: number;
  canLink: boolean;
  /** May remove a link from a row (the person may edit the host object). */
  canUnlink: boolean;
  canCreate: boolean;
  createTitle: string | null;
  /** Every linked ref of the source type (the picker marks them as linked). */
  linkedRefs: string[];
}

export interface ObjectExtensionsView {
  panels: PanelView[];
  links: LinksView;
}

export interface CreateFormView {
  fields: FormField[];
  appName: string;
  actionTitle: string | null;
}

export type CreateResult =
  | { ok: true; ref: string; url: string | null; title: string | null; /** false: created, but the link could not be saved. */ linked: boolean }
  | { ok: false; fieldErrors: Record<string, string>; message: string | null };

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms);
    }),
  ]);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Columns that still exist: a `values.<field id>` column whose field is gone from the container is left out. */
function liveColumns(def: LinkedListDefinition, container: unknown): PanelColumn[] {
  const fields = containerFields(container);
  if (!fields) return def.columns;
  const ids = new Set(fields.map((f) => f.id));
  return def.columns.filter((c) => {
    const id = fieldIdOfPath(c.path);
    return id === null || ids.has(id);
  });
}

function emptyView(p: { id: string; def: LinkedListDefinition }, app: CatalogApp | undefined, state: PanelState): PanelView {
  const def = p.def;
  return {
    id: p.id,
    title: def.title,
    app: def.source.app,
    appName: app?.name ?? def.source.app,
    typeTitle: app?.resources.find((r) => r.type === def.source.type)?.title ?? null,
    scopeLabel: def.source.scope?.label ?? null,
    state,
    columns: def.columns.map((c) => ({ label: c.label })),
    rows: [],
    truncated: false,
    limit: def.limit,
    canLink: false,
    canUnlink: false,
    canCreate: false,
    createTitle: null,
    linkedRefs: [],
  };
}

interface AppBatch {
  app: CatalogApp;
  panels: Array<{ id: string; def: LinkedListDefinition }>;
}

interface AppResult {
  error: "unavailable" | "no_access" | null;
  containers: Map<string, Record<string, unknown> | null>;
  objects: Map<string, Record<string, unknown> | null>;
  truncatedTypes: Set<string>;
}

export function createPanelService<V extends LinkViewer>(deps: PanelServiceDeps<V>) {
  const self = deps.portal.ownApp;
  const timeoutMs = deps.panelTimeoutMs ?? DEFAULT_PANEL_TIMEOUT_MS;
  const locale = deps.locale ?? "pl-PL";

  /** The host placement of one of this app's refs (`mikroapps://bookworks/customer/…` → `bookworks.customer`). */
  function placementOfRef(ref: string): string | null {
    const p = parseRef(ref);
    if (!p || p.app !== self) return null;
    const type = `${p.app}.${p.name}`;
    return deps.placements.includes(type) ? type : null;
  }

  async function remote(viewer: V, subject: string, app: CatalogApp, scopes: readonly string[]): Promise<AppApiCall> {
    const call = await deps.portal.appCall(viewer.organizationId, app.app, { subject, scopes: [...new Set(scopes)], apiBase: app.apiBase });
    return { ...call, timeoutMs };
  }

  async function requireAccess(viewer: V, ref: string, manage: boolean): Promise<ObjectAccess> {
    const access = await deps.objectAccess(viewer, ref);
    if (!access || !access.canView) throw new PanelsError("not_found");
    if (manage && !access.canManage) throw new PanelsError("forbidden");
    return access;
  }

  /** A stored panel of the object's placement (another placement's panel id is `not_found`). */
  async function panelFor(viewer: V, panelId: string, ref: string): Promise<LinkedListDefinition> {
    const stored = await deps.panels.get(viewer, panelId);
    if (!stored || !stored.read.ok || stored.placement !== placementOfRef(ref)) throw new PanelsError("not_found");
    return stored.read.definition;
  }

  async function catalogOf(viewer: V): Promise<CatalogApp[]> {
    try {
      return await deps.portal.getCatalog(viewer.organizationId);
    } catch (e) {
      if (PortalError.is(e)) throw new PanelsError("portal_unavailable");
      throw e;
    }
  }

  function appFailure(e: unknown): never {
    if (PanelsError.is(e)) throw e;
    if (AppApiError.is(e)) throw new PanelsError(e.code === "no_access" ? "no_access" : "app_unavailable");
    if (PlatformCallError.is(e) || e instanceof TimeoutError) throw new PanelsError("app_unavailable");
    throw e;
  }

  function sourceOf(def: LinkedListDefinition, catalog: CatalogApp[]) {
    const found = findResource(catalog, def.source.type);
    if (!found || !isReadable(found.resource, deps.requires)) throw new PanelsError("app_unavailable");
    return { app: found.app as CatalogApp, resource: found.resource };
  }

  async function readApp(viewer: V, subject: string, batch: AppBatch, links: PortalLinkEntry[], canManage: boolean, catalog: readonly CatalogApp[]): Promise<AppResult> {
    const result: AppResult = { error: null, containers: new Map(), objects: new Map(), truncatedTypes: new Set() };
    const { app } = batch;
    const types = new Set(batch.panels.map((p) => p.def.source.type));
    const readable = app.resources.filter((r) => (types.has(r.type) || batch.panels.some((p) => scopeTypeOf(p.def) === r.type)) && isReadable(r, deps.requires));
    if (readable.length === 0) return result;
    const readScopes = [...new Set(readable.map((r) => r.readScope!))];
    const resourceOf = (type: string) => readable.find((r) => r.type === type);
    const collectionOf = (type: string) => resourceOf(type)?.collection;
    // Containers are read with the create actions' write scopes too (for people who may add from the page): an app
    // tells what the token's person may do there (`canCreateRecords`, fields' `editable`) only to a write-capable token.
    const createScopes = canManage ? [...new Set(batch.panels.flatMap((p) => createActionOf(p.def, catalog, deps.requires)?.scope ?? []))] : [];

    const wanted = links.filter((l) => {
      const t = typeOfRef(l.other);
      return t !== null && types.has(t) && !!collectionOf(t);
    });
    for (const l of wanted.slice(OBJECTS_PER_APP)) result.truncatedTypes.add(typeOfRef(l.other)!);
    const toRead = wanted.slice(0, OBJECTS_PER_APP);

    try {
      await withTimeout(
        (async () => {
          const call = await remote(viewer, subject, app, readScopes);
          const containerCall = createScopes.length > 0 ? await remote(viewer, subject, app, [...readScopes, ...createScopes]) : call;
          const scopeRefs = [...new Set(batch.panels.map((p) => p.def.source.scope?.ref).filter((r): r is string => !!r))];
          const containerReads = scopeRefs.map(async (ref) => {
            const p = parsePanelRef(ref)!;
            const collection = collectionOf(`${p.app}.${p.name}`);
            if (collection) result.containers.set(ref, await getObject(containerCall, collection, p.id));
          });
          const byType = new Map<string, string[]>();
          for (const l of toRead) {
            const t = typeOfRef(l.other)!;
            byType.set(t, [...(byType.get(t) ?? []), parsePanelRef(l.other)!.id]);
          }
          const objectReads = [...byType].map(async ([t, ids]) => {
            const got = await getMany(call, collectionOf(t)!, ids, repeatableFilterMax(resourceOf(t)!, "id"));
            for (const [id, obj] of got) result.objects.set(`${t}/${id}`, obj);
          });
          await Promise.all([...containerReads, ...objectReads]);
        })(),
        timeoutMs,
      );
    } catch (e) {
      const noAccess = AppApiError.is(e) && e.code === "no_access";
      if (!noAccess) deps.log?.({ level: "warn", evt: "panels.app_failed", app: app.app, error: e instanceof Error ? e.message : String(e) });
      result.error = noAccess ? "no_access" : "unavailable";
    }
    return result;
  }

  /** Panels of the object for this person. Panels whose app is not enabled for the company are left out. */
  async function loadPanels(viewer: V, ref: string, access: ObjectAccess, stored: readonly StoredPanelLike[], portal = deps.portal): Promise<PanelView[]> {
    const defs = stored.flatMap((s) => (s.read.ok ? [{ id: s.id, def: s.read.definition }] : []));
    if (defs.length === 0) return [];
    let catalog: CatalogApp[];
    let entries: PortalLinkEntry[];
    try {
      [catalog, entries] = await Promise.all([portal.getCatalog(viewer.organizationId), portal.listLinks(viewer.organizationId, [ref])]);
    } catch (e) {
      if (!PortalError.is(e)) throw e;
      return defs.map((p) => emptyView(p, undefined, "unavailable"));
    }
    const links = entries.filter((e) => e.ref === ref).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const shown = defs.filter((p) => catalog.some((a) => a.app === p.def.source.app));
    const batches = new Map<string, AppBatch>();
    for (const p of shown) {
      const app = catalog.find((a) => a.app === p.def.source.app)!;
      const b = batches.get(app.app) ?? { app, panels: [] };
      b.panels.push(p);
      batches.set(app.app, b);
    }
    const subject = links.length > 0 || shown.some((p) => p.def.source.scope) ? await deps.subjectOf(viewer) : "";
    const results = new Map<string, AppResult>();
    await Promise.all([...batches.values()].map(async (b) => results.set(b.app.app, await readApp(viewer, subject, b, links, access.canManage, catalog))));
    const fmt = { locale, timeZone: deps.timeZone(viewer) };

    return shown.map((p): PanelView => {
      const def = p.def;
      const app = catalog.find((a) => a.app === def.source.app)!;
      if (panelProblems(def, catalog, deps.requires).some((x) => x.code === "source_unreadable")) return emptyView(p, app, "not_readable");
      const r = results.get(app.app)!;
      if (r.error) return emptyView(p, app, r.error);
      const scopeRef = def.source.scope?.ref;
      const container = scopeRef ? r.containers.get(scopeRef) : undefined;
      if (scopeRef && r.containers.has(scopeRef) && container === null) return emptyView(p, app, "scope_missing");
      const ofType = links.filter((l) => typeOfRef(l.other) === def.source.type);
      const matched = ofType.flatMap((l) => {
        const obj = r.objects.get(`${def.source.type}/${parsePanelRef(l.other)!.id}`);
        return obj && matchesScope(obj, def.source.scope) ? [{ link: l, obj }] : [];
      });
      const columns = liveColumns(def, container);
      const resource = app.resources.find((x) => x.type === def.source.type);
      const create = createActionOf(def, catalog, deps.requires);
      return {
        ...emptyView(p, app, "ready"),
        scopeLabel: def.source.scope?.label ?? containerName(container),
        columns: columns.map((c) => ({ label: c.label })),
        rows: sortObjects(matched, def.sort, (x) => x.obj).map(({ link, obj }) => ({
          linkId: link.id,
          ref: link.other,
          title: titleOf(obj),
          url: safeUrl(obj.url),
          cells: columns.map((c) => displayValue(obj, c, fmt)),
        })),
        truncated: r.truncatedTypes.has(def.source.type),
        canLink: access.canManage && def.actions.link && !!resource && canSearch(resource),
        canUnlink: access.canManage,
        canCreate: access.canManage && !!create && (!scopeRef || !!container) && (!resource?.collection || containerCanCreate(container, resource.collection) !== false),
        createTitle: create?.title ?? null,
        linkedRefs: ofType.map((l) => l.other),
      };
    });
  }

  /** Panels and the links section of one object; objects shown in a panel are not repeated in the section. */
  async function loadObjectExtensions(viewer: V, ref: string): Promise<ObjectExtensionsView> {
    const access = await requireAccess(viewer, ref, false);
    const placement = placementOfRef(ref);
    const stored = placement ? await deps.panels.list(viewer, placement) : [];
    const portal = memoizeListLinks(deps.portal);
    const linkService = createLinkService({ ...deps, portal });
    const [panels, links] = await Promise.all([loadPanels(viewer, ref, access, stored, portal), linkService.loadLinks(viewer, ref)]);
    if (links.state !== "ready") return { panels, links };
    const claimed = new Set(panels.flatMap((p) => (p.state === "ready" ? p.rows.map((r) => r.ref) : [])));
    const items = links.items.filter((i) => !claimed.has(i.ref));
    return { panels, links: { ...links, items, shownInPanels: links.items.length - items.length } };
  }

  /** The picker of a panel: the source app's search, limited to the source type and – with a scope – its container. */
  async function searchPanelTargets(viewer: V, panelId: string, ref: string, rawQuery: string): Promise<LinkSearchResult> {
    await requireAccess(viewer, ref, true);
    const def = await panelFor(viewer, panelId, ref);
    if (!def.actions.link) throw new PanelsError("forbidden");
    const q = rawQuery.trim().slice(0, 100);
    if (q.length < 2) return { groups: [], skipped: [] };
    const catalog = await catalogOf(viewer);
    const { app, resource } = sourceOf(def, catalog);
    if (!canSearch(resource)) throw new PanelsError("forbidden");
    const subject = await deps.subjectOf(viewer);
    try {
      const hits = await withTimeout(
        (async () => {
          const call = await remote(viewer, subject, app, [resource.readScope]);
          const scope = def.source.scope;
          // The app narrows its search to the container itself when the type declares that search filter (§3.4).
          const filterName = scope ? `${scope.property}Id` : null;
          const narrowed = !!filterName && hasSearchFilter(resource, filterName);
          const filters = narrowed && scope ? { [filterName!]: parsePanelRef(scope.ref)!.id } : undefined;
          const found = (await searchApp(call, q, { types: [def.source.type], limit: SEARCH_LIMIT, ...(filters ? { filters } : {}) })).filter((h) => typeOfRef(h.ref) === def.source.type);
          if (!scope || narrowed) return found;
          // Summaries do not say which container an object is in: read the hits to keep the scope's ones.
          const objects = await getMany(call, resource.collection, found.map((h) => parsePanelRef(h.ref)!.id), repeatableFilterMax(resource, "id"));
          return found.filter((h) => matchesScope(objects.get(parsePanelRef(h.ref)!.id), scope));
        })(),
        timeoutMs,
      );
      const typeTitle = resource.title ?? null;
      const shaped = hits.map((h) => ({ ref: h.ref, title: h.title, subtitle: h.subtitle ?? null, status: h.status ?? null, typeTitle, url: safeUrl(h.url) }));
      return { groups: shaped.length > 0 ? [{ app: app.app, name: app.name, hits: shaped }] : [], skipped: [] };
    } catch (e) {
      const reason = AppApiError.is(e) && e.code === "no_access" ? ("no_access" as const) : ("unavailable" as const);
      if (reason === "unavailable") deps.log?.({ level: "warn", evt: "panels.search_failed", app: app.app, error: e instanceof Error ? e.message : String(e) });
      return { groups: [], skipped: [{ app: app.app, name: app.name, reason }] };
    }
  }

  /** Links an existing object from a panel's picker: it must be of the panel's type and in its scope. */
  async function linkFromPanel(viewer: V, panelId: string, ref: string, otherRef: string): Promise<{ id: string }> {
    await requireAccess(viewer, ref, true);
    const def = await panelFor(viewer, panelId, ref);
    if (!def.actions.link) throw new PanelsError("forbidden");
    if (typeOfRef(otherRef) !== def.source.type) throw new PanelsError("invalid");
    if (def.source.scope) {
      const catalog = await catalogOf(viewer);
      const { app, resource } = sourceOf(def, catalog);
      const subject = await deps.subjectOf(viewer);
      let obj: Record<string, unknown> | null;
      try {
        obj = await withTimeout(
          (async () => getObject(await remote(viewer, subject, app, [resource.readScope]), resource.collection, parsePanelRef(otherRef)!.id))(),
          timeoutMs,
        );
      } catch (e) {
        appFailure(e);
      }
      if (!obj) throw new PanelsError("not_visible");
      if (!matchesScope(obj, def.source.scope)) throw new PanelsError("invalid");
    }
    try {
      return await createLinkService(deps).createLink(viewer, ref, otherRef);
    } catch (e) {
      if (LinksError.is(e)) throw new PanelsError(e.code === "limit" ? "conflict" : e.code);
      throw e;
    }
  }

  async function createContext(viewer: V, panelId: string, ref: string) {
    await requireAccess(viewer, ref, true);
    const def = await panelFor(viewer, panelId, ref);
    const catalog = await catalogOf(viewer);
    const action = createActionOf(def, catalog, deps.requires);
    if (!action) throw new PanelsError("create_unavailable");
    const { app, resource } = sourceOf(def, catalog);
    const subject = await deps.subjectOf(viewer);
    let container: Record<string, unknown> | null = null;
    if (def.source.scope) {
      const t = scopeTypeOf(def);
      const cr = t ? app.resources.find((x) => x.type === t) : undefined;
      if (!cr || !isReadable(cr, deps.requires)) throw new PanelsError("create_unavailable");
      try {
        // With the action's write scope: the app then says what this person may do there (`canCreateRecords`, `editable`).
        container = await withTimeout(
          (async () => getObject(await remote(viewer, subject, app, [cr.readScope, action.scope!]), cr.collection, parsePanelRef(def.source.scope!.ref)!.id))(),
          timeoutMs,
        );
      } catch (e) {
        appFailure(e);
      }
      if (!container) throw new PanelsError("scope_missing");
      if (containerCanCreate(container, resource.collection) === false) throw new PanelsError("create_forbidden");
    }
    const scope = def.source.scope ? { property: def.source.scope.property, id: parsePanelRef(def.source.scope.ref)!.id } : null;
    const form: CreateForm | null = createFormFor({ action, scope, container });
    if (!form) throw new PanelsError("form_unsupported");
    return { def, app, readScope: resource.readScope, action, form, subject };
  }

  /** The "add new" form of a panel, generated from the container's fields (TableWorks table) or the action's input. */
  async function loadCreateForm(viewer: V, panelId: string, ref: string): Promise<CreateFormView> {
    const ctx = await createContext(viewer, panelId, ref);
    return { fields: ctx.form.fields, appName: ctx.app.name, actionTitle: ctx.action.title ?? null };
  }

  /**
   * Creates the object in the other app ON BEHALF OF the person (their rights there apply; §3.5) and links it to the
   * host object. `idempotencyKey` comes from the form (one per opened form), so a retried submit never creates twice.
   */
  async function createFromPanel(viewer: V, panelId: string, ref: string, values: FormValues, idempotencyKey: string): Promise<CreateResult> {
    if (!IDEMPOTENCY_RE.test(idempotencyKey)) throw new PanelsError("invalid");
    const ctx = await createContext(viewer, panelId, ref);
    const built = buildActionInput(ctx.form, values);
    if (!built.ok) return { ok: false, fieldErrors: built.errors, message: null };
    let answer;
    try {
      answer = await withTimeout(
        deps.portal.callAction(ctx.app.app, ctx.action.name, built.input, {
          organizationId: viewer.organizationId,
          idempotencyKey: `${deps.idempotencyPrefix ?? `${self}-panel-`}${idempotencyKey}`,
          apiBase: ctx.app.apiBase,
          subject: ctx.subject,
          // Read too: the answer is then the full object (title, url), not only the envelope (§3.5).
          scopes: [ctx.action.scope!, ctx.readScope],
        }),
        timeoutMs,
      );
    } catch (e) {
      appFailure(e);
    }
    const body = isRecord(answer.body) ? answer.body : {};
    const userMessage = typeof body.userMessage === "string" ? body.userMessage : undefined;
    if (answer.status === 403) throw new PanelsError(body.error === "no_access" ? "no_access" : "create_forbidden", userMessage);
    if (answer.status === 422) {
      const fieldErrors = fieldErrorsFrom(ctx.form, body.details);
      const adapter = ctx.form.adapter as { kind: string; scopeKey?: string };
      // The container itself is the problem (`/tableId`: deleted, or not visible to this person).
      if (adapter.kind === "container_fields" && Array.isArray(body.details) && body.details.some((d) => isRecord(d) && d.path === `/${adapter.scopeKey}`)) {
        throw new PanelsError("scope_missing");
      }
      return { ok: false, fieldErrors, message: fieldErrors[""] ?? null };
    }
    if (answer.status === 409) throw new PanelsError("conflict", userMessage);
    if (answer.status === 404) throw new PanelsError("create_unavailable");
    if (answer.status !== 200 || !isRecord(body.data)) throw new PanelsError("app_unavailable", userMessage);
    const data = body.data;
    const created = typeof data.ref === "string" && typeOfRef(data.ref) === ctx.def.source.type ? data.ref : null;
    if (!created) throw new PanelsError("app_unavailable");
    let linked = true;
    try {
      await deps.portal.putLink(viewer.organizationId, [ref, created], ctx.subject);
    } catch (e) {
      if (!PortalError.is(e)) throw e;
      deps.log?.({ level: "warn", evt: "panels.link_after_create_failed", code: e.code });
      linked = false;
    }
    return { ok: true, ref: created, url: safeUrl(data.url), title: titleOf(data), linked };
  }

  return { placementOfRef, loadPanels, loadObjectExtensions, searchPanelTargets, linkFromPanel, loadCreateForm, createFromPanel };
}

export type PanelService<V extends LinkViewer> = ReturnType<typeof createPanelService<V>>;
