/**
 * The platform API of one app (contract §3–4) over its resource registry, action registry and event catalogue:
 *
 *   export const platform = createPlatformApi({ app: "bookworks", name: "Bookworks", resources, actions, events, … });
 *   // app/api/v1/manifest/route.ts
 *   export const GET = () => platform.handleManifest();
 *   // app/api/v1/[...path]/route.ts
 *   export const GET = (req, { params }) => platform.dispatch(req, (await params).path);
 *   export const POST = GET;
 *
 * Every request: token (401) → rate limit per (organization, client) (429) → the app's principal resolver
 * (403 organization_unavailable / no_access) → scope (403 insufficient_scope) → the resource / action.
 * Unexpected errors are logged and answered `500 server_error` without details.
 */
import type { AnyPgDatabase } from "./db";
import { apiJson, ApiProblem, clip, guarded, invalidRequest, apiError, notFound, rateLimited } from "./http";
import { encodeCursor, parseLimit, parseListQuery, singleParams } from "./listing";
import { buildManifest, type ExtensionPoint, type Manifest, type ManifestScope, type ManifestUsageMetric } from "./manifest";
import { requireScope, verifyRequestToken, type BasePrincipal, type PrincipalResolver } from "./principal";
import { parseRef, typeOf, UUID_RE } from "./refs";
import { envelopeOnly, manifestResource, readableWith, type ResourceDef, type Summary } from "./resources";
import type { PlatformLimiter } from "./limiter";
import type { TokenVerifier } from "./token";
import type { EventCatalog } from "./events/catalog";
import { executeAction, type ActionSucceeded, type ExecuteDeps } from "./actions/execute";
import { createActionRegistry, type SchemaDocs } from "./actions/registry";
import type { ActionBaseCtx, ActionDef } from "./actions/types";
import type { IdempotencyStore } from "./actions/idempotency";
import type { PlatformTexts } from "./texts";

export const MAX_RESOLVE_REFS = 50;
export const SEARCH_DEFAULT_LIMIT = 10;
export const SEARCH_MAX_LIMIT = 25;

export interface PlatformApiOptions<P extends BasePrincipal, C, AC> {
  app: string;
  /** Display name of the app ("Bookworks"). */
  name: string;
  scopes: readonly ManifestScope[];
  resources: readonly ResourceDef<C>[];
  actions?: readonly ActionDef<AC>[];
  /** Polish annotations of action input schemas (manifest only). */
  actionDocs?: SchemaDocs;
  /** Default of `ActionDef.refuseUnknownProperties` for every action (TableWorks: true). */
  refuseUnknownProperties?: boolean;
  events?: EventCatalog;
  requires?: readonly string[];
  subscriptions?: readonly string[];
  /** Static, or computed per manifest request. */
  extensionPoints?: readonly ExtensionPoint[] | (() => readonly ExtensionPoint[]);
  /** §5a.3 metrics the app reports (`standardUsageMetrics(app)` for the conventional three). */
  usageMetrics?: readonly ManifestUsageMetric[];

  /**
   * Lazy per-request dependencies (env-derived, created on first use so `next build` needs none). The kit calls this
   * on every request; return a process-wide singleton.
   */
  deps(): PlatformApiDeps<P>;
  /** The app's request context of resources (principal + tenant-scoped db handle, app URL…). */
  createContext(principal: P, db: AnyPgDatabase): C;
  /** The app's action context from the kit's base context (savepoint `tx`, `now`, `afterCommit`). */
  createActionContext?(base: ActionBaseCtx<P, AnyPgDatabase>): AC;
  /**
   * The principal used to read the ENVELOPE of an action's result when the token lacks the resource's read scope
   * (§3.5). Default: the same principal with the read scope added. Apps with row filters (an employee sees only own
   * bookings) also lift the filter here, since only envelope fields are returned.
   */
  envelopePrincipal?(principal: P, readScope: string): P;
  texts?: PlatformTexts;
  maxActionBodyBytes?: number;
  log?: (msg: string, err?: unknown) => void;
  /**
   * Every authenticated, rate-limit-passed request with a resolved principal (usage counting: `{app}.api_requests`).
   * Errors are logged and ignored – counting never fails a request.
   */
  onRequest?(info: { principal: P; kind: RequestKind; db: AnyPgDatabase }): Promise<void> | void;
  /** See `ExecuteDeps.onActionSucceeded` (audit of API writes). */
  onActionSucceeded?(info: ActionSucceeded<P, AC>): Promise<void> | void;
}

export type RequestKind = "list" | "get" | "resolve" | "search" | "action" | (string & {});

export interface PlatformApiDeps<P extends BasePrincipal> {
  db: AnyPgDatabase;
  verifier: TokenVerifier;
  /** The manifest `apiBase` = token audience. */
  audience: string;
  limiter: PlatformLimiter;
  resolvePrincipal: PrincipalResolver<P>;
  /** Required when the app has actions. */
  idempotency?: IdempotencyStore<AnyPgDatabase>;
  now?: () => Date;
}

export function createPlatformApi<P extends BasePrincipal, C, AC = C>(opts: PlatformApiOptions<P, C, AC>) {
  const { app } = opts;
  const resources = opts.resources;
  const byCollection = new Map(resources.map((r) => [r.collection, r]));
  const byName = new Map(resources.map((r) => [r.name, r]));
  if (byCollection.size !== resources.length || byName.size !== resources.length) throw new Error("duplicate resource names or collections");
  const registry = createActionRegistry(app, opts.actions ?? [], opts.actionDocs, {
    ...(opts.refuseUnknownProperties !== undefined ? { refuseUnknownProperties: opts.refuseUnknownProperties } : {}),
  });
  for (const a of registry.actions) {
    // The returned object must be a resource of this app; an action without one (`output`, `returnsObject: false`)
    // may be named after something that is not a resource (`tableworks.field.delete`).
    const r = registry.resultResource(a);
    if (r !== null && !byName.has(r)) throw new Error(`action ${registry.nameOf(a)}: unknown result resource ${r}`);
  }
  const searchFilterDefs = new Map(resources.flatMap((r) => (r.searchFilters ?? []).map((f) => [f.name, f] as const)));
  const log = opts.log ?? ((msg: string, err?: unknown) => console.error(msg, err instanceof Error ? err.message : (err ?? "")));

  async function principalOf(req: Request, kind: RequestKind): Promise<{ principal: P; deps: PlatformApiDeps<P> }> {
    const deps = opts.deps();
    const token = await verifyRequestToken(req, deps.verifier);
    const hit = await deps.limiter(`${token.organizationId}:${token.clientId}`);
    if (!hit.allowed) throw new ApiProblem(rateLimited(hit.retryAfterSec));
    const principal = await deps.resolvePrincipal(token);
    if (opts.onRequest) {
      try {
        await opts.onRequest({ principal, kind, db: deps.db });
      } catch (e) {
        log("[platform.api] onRequest failed (ignored)", e);
      }
    }
    return { principal, deps };
  }

  /**
   * The platform API's request pipeline for an app's OWN routes (token → rate limit → principal → `onRequest`):
   * returns the principal and the root db, or throws `ApiProblem` (wrap the route in `guarded`).
   */
  async function authenticate(req: Request, kind: RequestKind = "get"): Promise<{ principal: P; db: AnyPgDatabase; deps: PlatformApiDeps<P> }> {
    const { principal, deps } = await principalOf(req, kind);
    return { principal, db: deps.db, deps };
  }

  const readable = (p: P, r: ResourceDef<C>) => readableWith(p.scopes, r);
  /** `requireScope` that also accepts `alsoReadableWith`. */
  const requireRead = (p: P, r: ResourceDef<C>) => {
    if (!readable(p, r)) requireScope(p, r.readScope);
  };

  function manifest(): Manifest {
    const ext = typeof opts.extensionPoints === "function" ? opts.extensionPoints() : (opts.extensionPoints ?? []);
    return buildManifest({
      app,
      name: opts.name,
      apiBase: opts.deps().audience,
      scopes: opts.scopes,
      resources: resources.map((r) => manifestResource(app, r)),
      events: opts.events?.manifestEvents() ?? [],
      actions: registry.manifestActions(),
      requires: opts.requires ?? [],
      subscriptions: opts.subscriptions ?? [],
      extensionPoints: ext,
      usageMetrics: opts.usageMetrics ?? [],
    });
  }

  function handleManifest(): Response {
    return apiJson(manifest());
  }

  function handleList(req: Request, collection: string): Promise<Response> {
    return guarded(async () => {
      const { principal, deps } = await principalOf(req, "list");
      const resource = byCollection.get(collection);
      if (!resource) return notFound();
      requireRead(principal, resource);
      const q = parseListQuery(new URL(req.url), resource.filters);
      const rows = await resource.list(opts.createContext(principal, deps.db), { ...q, limit: q.limit + 1 });
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      return apiJson({ data: page.map((r) => r.data), nextCursor: rows.length > q.limit && last ? encodeCursor(last.key) : null });
    }, log);
  }

  function handleGet(req: Request, collection: string, id: string): Promise<Response> {
    return guarded(async () => {
      const { principal, deps } = await principalOf(req, "get");
      const resource = byCollection.get(collection);
      if (!resource) return notFound();
      requireRead(principal, resource);
      singleParams(new URL(req.url), []);
      const data = UUID_RE.test(id) ? await resource.get(opts.createContext(principal, deps.db), id.toLowerCase()) : null;
      return data ? apiJson({ data }) : notFound();
    }, log);
  }

  function handleResolve(req: Request): Promise<Response> {
    return guarded(async () => {
      const { principal, deps } = await principalOf(req, "resolve");
      const url = new URL(req.url);
      for (const k of url.searchParams.keys()) if (k !== "ref") return invalidRequest(`unknown parameter: ${clip(k)}`);
      const refs = url.searchParams.getAll("ref");
      if (refs.length < 1 || refs.length > MAX_RESOLVE_REFS) return invalidRequest(`ref: expected 1–${MAX_RESOLVE_REFS} values`);
      const parsed = refs.map((ref) => ({ ref, parts: parseRef(ref) }));
      const malformed = parsed.find((p) => !p.parts);
      if (malformed) return invalidRequest(`ref: not a mikroapps reference: ${clip(malformed.ref, 200)}`);

      const ctx = opts.createContext(principal, deps.db);
      // One query per resource type; anything the token may not read is reported as not found.
      const idsByName = new Map<string, Set<string>>();
      for (const { parts } of parsed) {
        if (parts!.app !== app || !UUID_RE.test(parts!.id)) continue;
        const resource = byName.get(parts!.name);
        if (!resource || !readable(principal, resource)) continue;
        (idsByName.get(resource.name) ?? idsByName.set(resource.name, new Set()).get(resource.name)!).add(parts!.id.toLowerCase());
      }
      const found = new Map<string, Summary>();
      for (const [name, ids] of idsByName) {
        for (const [id, s] of await byName.get(name)!.summaries(ctx, [...ids])) found.set(`${name}/${id}`, s);
      }
      return apiJson({
        data: parsed.map(({ ref, parts }) => {
          // Only this app's refs can be found (another app's ref with the same name and id must not match).
          const s = parts!.app === app ? found.get(`${parts!.name}/${parts!.id.toLowerCase()}`) : undefined;
          // The entry echoes the ref exactly as it was asked for.
          return s ? { ...s, ref } : { ref, error: "not_found" };
        }),
      });
    }, log);
  }

  function handleSearch(req: Request): Promise<Response> {
    return guarded(async () => {
      const { principal, deps } = await principalOf(req, "search");
      const url = new URL(req.url);
      for (const k of url.searchParams.keys()) {
        if (k !== "q" && k !== "type" && k !== "limit" && !searchFilterDefs.has(k)) return invalidRequest(`unknown parameter: ${clip(k)}`);
      }
      const qs = url.searchParams.getAll("q");
      const q = qs[0]?.trim() ?? "";
      if (qs.length !== 1 || q.length < 2 || q.length > 100) return invalidRequest("q: expected one value of 2–100 characters");
      const limits = url.searchParams.getAll("limit");
      if (limits.length > 1) return invalidRequest("repeated parameter: limit");
      const limit = parseLimit(limits[0] ?? null, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
      const filters: Record<string, string> = {};
      for (const [name, def] of searchFilterDefs) {
        const values = url.searchParams.getAll(name);
        if (values.length === 0) continue;
        if (values.length > 1) return invalidRequest(`repeated parameter: ${name}`);
        const parsed = def.schema.safeParse(values[0]);
        if (!parsed.success) return invalidRequest(`${name}: invalid value`);
        filters[name] = parsed.data;
      }
      const types = url.searchParams.getAll("type");
      const unknown = types.find((t) => !resources.some((r) => typeOf(app, r.name) === t));
      if (unknown) return invalidRequest(`type: unknown resource type: ${clip(unknown)}`);
      const given = Object.keys(filters);
      const wanted = resources.filter(
        (r) =>
          r.search &&
          (types.length === 0 || types.includes(typeOf(app, r.name))) &&
          readable(principal, r) &&
          given.every((n) => (r.searchFilters ?? []).some((f) => f.name === n)),
      );
      const ctx = opts.createContext(principal, deps.db);
      const data: Summary[] = [];
      for (const resource of wanted) {
        if (data.length >= limit) break;
        const own = Object.fromEntries(Object.entries(filters).filter(([n]) => (resource.searchFilters ?? []).some((f) => f.name === n)));
        data.push(...(await resource.search!(ctx, q, limit - data.length, own)));
      }
      return apiJson({ data: data.slice(0, limit) });
    }, log);
  }

  /** `POST /api/v1/actions/{action}` (§3.5). */
  function handleAction(req: Request, action: string): Promise<Response> {
    return guarded(async () => {
      const { principal, deps } = await principalOf(req, "action");
      if (!deps.idempotency || !opts.createActionContext) throw new Error("createPlatformApi: actions need deps().idempotency and createActionContext");
      const exec: ExecuteDeps<P, AC> = {
        registry,
        db: deps.db,
        idempotency: deps.idempotency,
        createActionContext: opts.createActionContext,
        readResult: (base, def, id) => readResult(base, def, id),
        ...(deps.now ? { now: deps.now } : {}),
        ...(opts.texts ? { texts: opts.texts } : {}),
        ...(opts.maxActionBodyBytes ? { maxBodyBytes: opts.maxActionBodyBytes } : {}),
        log,
        ...(opts.onActionSucceeded ? { onActionSucceeded: opts.onActionSucceeded } : {}),
      };
      return executeAction(req, action, principal, exec);
    }, log);
  }

  /** The object after an action: full with the read scope, else envelope fields only (§3.5). */
  async function readResult(base: ActionBaseCtx<P, AnyPgDatabase>, def: ActionDef<AC>, id: string): Promise<Record<string, unknown> | null> {
    const name = registry.resultResource(def);
    const resource = name ? byName.get(name) : undefined;
    if (!resource) return null;
    if (readableWith(base.principal.scopes, resource)) {
      const full = await resource.get(opts.createContext(base.principal, base.tx), id);
      if (full) return full;
    }
    const widened = opts.envelopePrincipal
      ? opts.envelopePrincipal(base.principal, resource.readScope)
      : ({ ...base.principal, scopes: new Set([...base.principal.scopes, resource.readScope]) } as P);
    const obj = await resource.get(opts.createContext(widened, base.tx), id);
    return obj ? envelopeOnly(obj) : null;
  }

  /**
   * One entry point for a catch-all route `app/api/v1/[...path]` (GET, HEAD, POST): manifest, resolve, search,
   * actions, lists and objects. Writes are only `POST /actions/{name}` (405 otherwise).
   */
  function dispatch(req: Request, segments: readonly string[]): Promise<Response> {
    const method = req.method.toUpperCase();
    const [first, second, ...rest] = segments;
    if (first === "actions" && segments.length === 2 && second) {
      if (method !== "POST") return Promise.resolve(apiError(405, "invalid_request", "method not allowed (actions are POST)", { headers: { Allow: "POST" } }));
      return handleAction(req, second);
    }
    if (method !== "GET" && method !== "HEAD") {
      return Promise.resolve(apiError(405, "invalid_request", "method not allowed (writes are actions: POST /api/v1/actions/{action})", { headers: { Allow: "GET" } }));
    }
    if (segments.length === 1 && first === "manifest") return Promise.resolve(handleManifest());
    if (segments.length === 1 && first === "resolve") return handleResolve(req);
    if (segments.length === 1 && first === "search") return handleSearch(req);
    if (segments.length === 1 && first) return handleList(req, first);
    if (segments.length === 2 && first && second && rest.length === 0) return handleGet(req, first, second);
    return Promise.resolve(notFound());
  }

  return {
    app,
    registry,
    resources,
    manifest,
    handleManifest,
    handleList,
    handleGet,
    handleResolve,
    handleSearch,
    handleAction,
    dispatch,
    authenticate,
    resourceByName: (name: string) => byName.get(name),
    resourceByCollection: (collection: string) => byCollection.get(collection),
  };
}

export type PlatformApi = ReturnType<typeof createPlatformApi>;
