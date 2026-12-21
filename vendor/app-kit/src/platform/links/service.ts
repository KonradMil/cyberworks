/**
 * Links between this app's objects and other apps' objects (contract §5a.2) – the app-independent part of the links
 * section and the link picker, as headless view models (markup stays in the app).
 *
 * - The registry lives in the portal; titles and states are always read from the owning app (`resolve` / `search`)
 *   with a token ON BEHALF OF the person looking, so nobody sees through a link what they could not see in the other
 *   app. An object they cannot see (or that was deleted) is an `unavailable` badge – never hidden, never removed.
 * - Who may see / manage the links of an object: the app's own rules (`objectAccess`).
 * - Which apps take part: the catalogue ∩ the scopes the app declares in `requires`; only read scopes are asked for.
 * - One slow or failing app never breaks the section or the picker: per-app timeouts, quiet notes.
 */
import { brandClass, isNamedError } from "../cross-graph";
import type { PlatformLimiter } from "../limiter";
import { parseRef, REF_RE } from "../refs";
import { AppApiError, PortalError } from "../portal/errors";
import { searchApp, resolveRefs, safeUrl } from "../portal/app-api";
import { catalogOperations, type PortalClient } from "../portal/client";
import type { CatalogApp, ObjectSummary, PortalLinkEntry, ResolveEntry } from "../portal/types";

export interface LinkViewer {
  organizationId: string;
}

export interface ObjectAccess {
  canView: boolean;
  canManage: boolean;
}

export interface LinkServiceDeps<V extends LinkViewer> {
  portal: PortalClient;
  /** Manifest `requires`. */
  requires: readonly string[];
  /** The app's rule: may this viewer see / manage the links of this (own) object? null = no such object. */
  objectAccess(viewer: V, ref: string): Promise<ObjectAccess | null>;
  /** The viewer's portal `sub` (tokens on behalf of them, `createdBy` of links). */
  subjectOf(viewer: V): Promise<string>;
  searchTimeoutMs?: number;
  resolveTimeoutMs?: number;
  searchLimitPerApp?: number;
  /**
   * Summaries of THIS app's objects linked to the object (the portal allows same-app links, e.g. card ↔ card in
   * KanbanWorks), read locally with the viewer's own rights; missing = unavailable. Omitted: same-app links show as
   * unavailable.
   */
  resolveOwn?(viewer: V, refs: readonly string[]): Promise<ReadonlyMap<string, ObjectSummary>>;
  /** Per-person limit of picker searches (KanbanWorks: 60 / min); key `{organizationId}:{subject}`. */
  searchLimiter?: PlatformLimiter;
  /**
   * Called after a link was created or removed through the service – activity entries, realtime pushes. Never
   * receives titles (the readers of an activity feed may not see the other object). Errors are logged, not thrown.
   */
  onChange?(viewer: V, change: { kind: "added" | "removed"; ref: string; other: string; linkId: string }): Promise<void> | void;
  log?: (entry: Record<string, unknown>) => void;
}

export type LinksErrorCode = "not_found" | "forbidden" | "invalid" | "not_visible" | "limit" | "portal_unavailable" | "rate_limited";

export class LinksError extends Error {
  constructor(
    readonly code: LinksErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "LinksError";
  }
  static is(e: unknown): e is LinksError {
    return e instanceof LinksError || (isNamedError(e, "LinksError") && "code" in (e as object));
  }
}
brandClass(LinksError, "LinksError");

/** An app whose objects can be linked: enabled for the company, searchable, and with a declared read scope. */
export interface LinkableApp {
  app: string;
  name: string;
  apiBase: string;
  /** Searchable resource types we hold the read scope of. */
  types: string[];
  /** Their Polish titles ("Karta", "Lista"). */
  typeTitles: string[];
  /** The read scopes of that app declared in `requires` – the only ones asked for on behalf of a person. */
  readScopes: string[];
}

export interface LinkItem {
  id: string;
  ref: string;
  app: string;
  appName: string;
  typeTitle: string | null;
  /** ok = resolved; unavailable = deleted or not visible to this person (or the app is gone); error = could not ask. */
  state: "ok" | "unavailable" | "error";
  title: string | null;
  subtitle: string | null;
  status: string | null;
  url: string | null;
  createdAt: string;
}

export type LinksView =
  | { state: "portal_unavailable"; canManage: boolean }
  | {
      state: "ready";
      canManage: boolean;
      linkableApps: Array<{ app: string; name: string; typeTitles: string[] }>;
      items: LinkItem[];
      /** Linked objects left out because a panel on the same page shows them (platform/panels). */
      shownInPanels?: number;
    };

export interface SearchHit {
  ref: string;
  title: string;
  subtitle: string | null;
  status: string | null;
  typeTitle: string | null;
  url: string | null;
}

export interface LinkSearchResult {
  groups: Array<{ app: string; name: string; hits: SearchHit[] }>;
  /** Apps left out: the person has no access there, or the app did not answer in time. */
  skipped: Array<{ app: string; name: string; reason: "no_access" | "unavailable" }>;
}

export const SEARCH_QUERY_MIN = 2;
export const SEARCH_QUERY_MAX = 100;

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

/** Other apps of the catalogue that can be linked to (see `LinkableApp`). */
export function linkableApps(catalog: readonly CatalogApp[], requires: readonly string[], self: string): LinkableApp[] {
  const held = new Set(requires);
  return catalog
    .filter((a) => a.app !== self)
    .map((a) => {
      const resources = a.resources.filter(
        (r) => r.type.startsWith(`${a.app}.`) && r.readScope && held.has(r.readScope) && catalogOperations(r).includes("search"),
      );
      return {
        app: a.app,
        name: a.name,
        apiBase: a.apiBase,
        types: resources.map((r) => r.type),
        typeTitles: resources.map((r) => r.title).filter((t): t is string => !!t),
        readScopes: a.scopes.filter((s) => s.access === "read" && held.has(s.name)).map((s) => s.name),
      };
    })
    .filter((a) => a.types.length > 0);
}

export function typeTitleOf(catalog: readonly CatalogApp[], ref: string): string | null {
  const p = parseRef(ref);
  if (!p) return null;
  return catalog.find((a) => a.app === p.app)?.resources.find((r) => r.type === `${p.app}.${p.name}`)?.title ?? null;
}

/** Badges of link entries from resolved summaries (pure – usable for any list of links). */
export function linkItems(entries: readonly PortalLinkEntry[], resolved: ReadonlyMap<string, ResolveEntry | "error">, catalog: readonly CatalogApp[]): LinkItem[] {
  return entries
    .map((e): LinkItem => {
      const appKey = parseRef(e.other)?.app ?? "";
      const r = resolved.get(e.other);
      const summary = r && r !== "error" && !("error" in r) ? (r as ObjectSummary) : null;
      return {
        id: e.id,
        ref: e.other,
        app: appKey,
        appName: catalog.find((a) => a.app === appKey)?.name ?? appKey,
        typeTitle: typeTitleOf(catalog, e.other),
        state: summary ? "ok" : r === "error" ? "error" : "unavailable",
        title: summary?.title ?? null,
        subtitle: summary?.subtitle ?? null,
        status: summary?.status ?? null,
        url: safeUrl(summary?.url),
        createdAt: e.createdAt,
      };
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function createLinkService<V extends LinkViewer>(deps: LinkServiceDeps<V>) {
  const self = deps.portal.ownApp;
  const searchTimeout = deps.searchTimeoutMs ?? 4_000;
  const resolveTimeout = deps.resolveTimeoutMs ?? 4_000;

  async function requireAccess(viewer: V, ref: string, manage: boolean): Promise<ObjectAccess> {
    const access = await deps.objectAccess(viewer, ref);
    if (!access || !access.canView) throw new LinksError("not_found");
    if (manage && !access.canManage) throw new LinksError("forbidden");
    return access;
  }

  function portalFailure(e: unknown): never {
    if (PortalError.is(e)) {
      if (e.code === "conflict") throw new LinksError("limit");
      if (e.code === "validation_failed" || e.code === "invalid_request") throw new LinksError("invalid", e.message);
      throw new LinksError("portal_unavailable", e.message);
    }
    throw e;
  }

  /** Summaries of other apps' refs, read with the person's token; per ref: the entry, or "error" (could not ask). */
  async function resolveForPerson(viewer: V, subject: string, catalog: readonly CatalogApp[], refs: readonly string[]): Promise<Map<string, ResolveEntry | "error">> {
    const byApp = new Map<string, string[]>();
    for (const r of refs) {
      const p = parseRef(r);
      if (p) byApp.set(p.app, [...(byApp.get(p.app) ?? []), r]);
    }
    const out = new Map<string, ResolveEntry | "error">();
    const held = new Set(deps.requires);
    await Promise.all(
      [...byApp].map(async ([appKey, appRefs]) => {
        if (appKey === self) {
          let own: ReadonlyMap<string, ObjectSummary> = new Map();
          try {
            if (deps.resolveOwn) own = await deps.resolveOwn(viewer, appRefs);
          } catch (e) {
            deps.log?.({ level: "warn", evt: "links.resolve_own_failed", error: e instanceof Error ? e.message : String(e) });
            for (const r of appRefs) out.set(r, "error");
            return;
          }
          for (const r of appRefs) out.set(r, own.get(r) ?? { ref: r, error: "not_found" });
          return;
        }
        const app = catalog.find((a) => a.app === appKey && a.app !== self);
        const readScopes = app ? app.scopes.filter((s) => s.access === "read" && held.has(s.name)).map((s) => s.name) : [];
        // Not enabled any more, or nothing we could read there: unavailable without calling it.
        if (!app || readScopes.length === 0) {
          for (const r of appRefs) out.set(r, { ref: r, error: "not_found" });
          return;
        }
        try {
          const call = await deps.portal.appCall(viewer.organizationId, appKey, { subject, scopes: readScopes, apiBase: app.apiBase });
          const resolved = await withTimeout(resolveRefs({ ...call, timeoutMs: resolveTimeout }, appRefs), resolveTimeout);
          for (const r of appRefs) out.set(r, resolved.get(r) ?? { ref: r, error: "not_found" });
        } catch (e) {
          // A person without access to that app sees nothing of it: unavailable, like an object they cannot see.
          const noAccess = AppApiError.is(e) && e.code === "no_access";
          if (!noAccess) deps.log?.({ level: "warn", evt: "links.resolve_failed", app: appKey, error: e instanceof Error ? e.message : String(e) });
          for (const r of appRefs) out.set(r, noAccess ? { ref: r, error: "no_access" } : "error");
        }
      }),
    );
    return out;
  }

  /** The links section of one object: every link as a badge, resolved for this person. */
  async function loadLinks(viewer: V, ref: string): Promise<LinksView> {
    const access = await requireAccess(viewer, ref, false);
    let catalog: CatalogApp[];
    let entries: PortalLinkEntry[];
    try {
      [catalog, entries] = await Promise.all([deps.portal.getCatalog(viewer.organizationId), deps.portal.listLinks(viewer.organizationId, [ref])]);
    } catch (e) {
      if (PortalError.is(e)) {
        deps.log?.({ level: "warn", evt: "links.portal_unavailable", code: e.code, status: e.status });
        return { state: "portal_unavailable", canManage: access.canManage };
      }
      throw e;
    }
    const mine = entries.filter((e) => e.ref === ref);
    const resolved = mine.length > 0 ? await resolveForPerson(viewer, await deps.subjectOf(viewer), catalog, mine.map((e) => e.other)) : new Map();
    return {
      state: "ready",
      canManage: access.canManage,
      linkableApps: linkableApps(catalog, deps.requires, self).map(({ app, name, typeTitles }) => ({ app, name, typeTitles })),
      items: linkItems(mine, resolved, catalog),
    };
  }

  /** Picker search across every linkable app, in parallel; a failing app is skipped with a note. */
  async function searchTargets(viewer: V, ref: string, rawQuery: string): Promise<LinkSearchResult> {
    await requireAccess(viewer, ref, true);
    const q = rawQuery.trim().slice(0, SEARCH_QUERY_MAX);
    if (q.length < SEARCH_QUERY_MIN) return { groups: [], skipped: [] };
    let catalog: CatalogApp[];
    try {
      catalog = await deps.portal.getCatalog(viewer.organizationId);
    } catch (e) {
      portalFailure(e);
    }
    const apps = linkableApps(catalog, deps.requires, self);
    if (apps.length === 0) return { groups: [], skipped: [] };
    const subject = await deps.subjectOf(viewer);
    if (deps.searchLimiter && !(await deps.searchLimiter(`${viewer.organizationId}:${subject}`)).allowed) throw new LinksError("rate_limited");
    const results = await Promise.all(
      apps.map(async (app) => {
        try {
          const call = await deps.portal.appCall(viewer.organizationId, app.app, { subject, scopes: app.readScopes, apiBase: app.apiBase });
          const hits = await withTimeout(searchApp({ ...call, timeoutMs: searchTimeout }, q, { types: app.types, limit: deps.searchLimitPerApp ?? 8 }), searchTimeout);
          return { app, ok: true as const, hits };
        } catch (e) {
          const reason = AppApiError.is(e) && e.code === "no_access" ? ("no_access" as const) : ("unavailable" as const);
          if (reason === "unavailable") deps.log?.({ level: "warn", evt: "links.search_failed", app: app.app, error: e instanceof Error ? e.message : String(e) });
          return { app, ok: false as const, reason };
        }
      }),
    );
    const out: LinkSearchResult = { groups: [], skipped: [] };
    for (const r of results) {
      if (!r.ok) {
        out.skipped.push({ app: r.app.app, name: r.app.name, reason: r.reason });
        continue;
      }
      const hits = r.hits
        .filter((h) => parseRef(h.ref)?.app === r.app.app && r.app.types.includes(h.type))
        .map((h) => ({ ref: h.ref, title: h.title, subtitle: h.subtitle, status: h.status, typeTitle: typeTitleOf(catalog, h.ref), url: safeUrl(h.url) }));
      if (hits.length > 0) out.groups.push({ app: r.app.app, name: r.app.name, hits });
    }
    return out;
  }

  /**
   * Links the object to another app's object. The person must be allowed to manage this object and must be able to
   * see the other one (resolved with their token) – a link to something they cannot see is refused.
   */
  async function createLink(viewer: V, ref: string, otherRef: string): Promise<{ id: string }> {
    await requireAccess(viewer, ref, true);
    const other = otherRef.length <= 300 && REF_RE.test(otherRef) ? parseRef(otherRef) : null;
    if (!other || other.app === self) throw new LinksError("invalid", "not a ref of another app");
    let catalog: CatalogApp[];
    try {
      catalog = await deps.portal.getCatalog(viewer.organizationId);
    } catch (e) {
      portalFailure(e);
    }
    const app = linkableApps(catalog, deps.requires, self).find((a) => a.app === other.app);
    if (!app || !app.types.includes(`${other.app}.${other.name}`)) throw new LinksError("invalid", "app or type not linkable");
    const subject = await deps.subjectOf(viewer);
    const entry = (await resolveForPerson(viewer, subject, catalog, [otherRef])).get(otherRef);
    if (entry === "error") throw new LinksError("portal_unavailable", "the other app did not answer");
    if (!entry || "error" in entry) throw new LinksError("not_visible");
    let id: string;
    try {
      id = (await deps.portal.putLink(viewer.organizationId, [ref, otherRef], subject)).id;
    } catch (e) {
      portalFailure(e);
    }
    await notify(viewer, { kind: "added", ref, other: otherRef, linkId: id });
    return { id };
  }

  async function notify(viewer: V, change: { kind: "added" | "removed"; ref: string; other: string; linkId: string }) {
    if (!deps.onChange) return;
    try {
      await deps.onChange(viewer, change);
    } catch (e) {
      deps.log?.({ level: "warn", evt: "links.on_change_failed", error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Removes one link of the object (the link must belong to THIS object). */
  async function removeLink(viewer: V, ref: string, linkId: string): Promise<void> {
    await requireAccess(viewer, ref, true);
    try {
      const entries = await deps.portal.listLinks(viewer.organizationId, [ref]);
      const entry = entries.find((e) => e.id === linkId && e.ref === ref);
      if (!entry) throw new LinksError("not_found");
      await deps.portal.deleteLink(viewer.organizationId, linkId);
      await notify(viewer, { kind: "removed", ref, other: entry.other, linkId });
    } catch (e) {
      if (LinksError.is(e)) throw e;
      portalFailure(e);
    }
  }

  return { loadLinks, searchTargets, createLink, removeLink, resolveForPerson };
}

export type LinkService<V extends LinkViewer> = ReturnType<typeof createLinkService<V>>;

/**
 * The portal client with ONE `listLinks` request per (company, refs) for its lifetime – create one per page view so
 * panels and the links section share the request. Everything else passes through.
 */
export function memoizeListLinks(portal: PortalClient): PortalClient {
  const memo = new Map<string, Promise<PortalLinkEntry[]>>();
  return new Proxy(portal, {
    get(target, prop, receiver) {
      if (prop !== "listLinks") return Reflect.get(target, prop, receiver);
      return (org: string, refs: readonly string[]) => {
        const key = JSON.stringify([org, [...refs].sort()]);
        let hit = memo.get(key);
        if (!hit) {
          hit = target.listLinks(org, refs);
          memo.set(key, hit);
          hit.catch(() => memo.delete(key));
        }
        return hit;
      };
    },
  });
}

/**
 * The object is gone for good: remove its links. With `movedTo` (a merge) the links are first re-created on the
 * surviving object, keeping their author.
 */
export async function dropLinksOf(portal: PortalClient, organizationId: string, ref: string, movedTo?: string | null): Promise<{ moved: number }> {
  let moved = 0;
  if (movedTo) {
    for (const e of await portal.listLinks(organizationId, [ref])) {
      if (e.ref !== ref || e.other === movedTo) continue;
      try {
        await portal.putLink(organizationId, [movedTo, e.other], e.createdBy);
        moved += 1;
      } catch (err) {
        if (!PortalError.is(err) || (err.code !== "conflict" && err.code !== "validation_failed")) throw err;
      }
    }
  }
  await portal.deleteLinksOf(organizationId, ref);
  return { moved };
}
