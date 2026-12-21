/**
 * The app's client of the portal and of the other apps (contract §2 item 3, §3.4–3.5, §5a) – one object per process
 * (keep it in `globalSingleton`), so tokens and the catalogue are cached once:
 *
 *   const portal = createPortalClient({ issuer, servicesUrl, clientId, clientSecret, ownApp: "bookworks", requires });
 *   const apps = await portal.getCatalog(orgId);                       // §5a.1, cached ≤ 5 min per company
 *   await portal.putLink(orgId, [myRef, otherRef], sub);               // §5a.2
 *   const hits = await portal.search(orgId, "kanbanworks", "przegląd", { subject: sub, scopes: [...] });
 *   await portal.callAction("kanbanworks", "kanbanworks.card.create", input, { organizationId, idempotencyKey, causedBy });
 *
 * Tokens (client-credentials grant at the token endpoint from discovery, the app's own credentials):
 * - `resource` = the target's `apiBase`: explicit option > static `apiBases` (PLATFORM_APP_API_BASES) > the catalogue.
 *   An app missing from the catalogue is never called (`app_unavailable`); nor is the app itself.
 * - `scope` = the target's scopes declared in `requires` (∩ `scopes` when given – a picker asks for read scopes only).
 * - On behalf of a person: `subject` = their `sub` → the target applies their own rights. Company-level (no subject)
 *   is for background work. The cache key includes subject, apiBase and scopes: a company-level token is never used
 *   for a person, nor one person's token for another.
 * - Cached until 60 s before expiry; concurrent requests for one key share one token request; at most `maxTokens`
 *   entries (expired first, then oldest evicted). A 401 from the target drops the token and retries once.
 * Every request: timeout, `redirect: "error"`, `cache: "no-store"`.
 */
import { clientBasicAuth } from "../basic-auth";
import { MAX_CAUSATION_DEPTH, type PlatformEventCausation } from "../events/causation";
import { CONNECTOR_APP_PREFIX, CONNECTOR_REQUIRES_READ, CONNECTOR_REQUIRES_WRITE } from "../manifest";
import { UUID_RE } from "../refs";
import { getMany, getObject, listObjects, postAction, resolveRefs, searchApp, type AppApiCall, type CallResult } from "./app-api";
import { PlatformCallError, PortalError } from "./errors";
import type { BatchLinkInput, BatchLinkResult, CatalogApp, CatalogResource, ObjectSummary, PortalLink, PortalLinkEntry, ResolveEntry } from "./types";

export interface PortalClientConfig {
  issuer: string;
  /** `{portal}/api/platform/v1`. */
  servicesUrl: string;
  clientId: string;
  clientSecret: string;
  /** This app's key (never called through the client). */
  ownApp: string;
  /** Manifest `requires`: scopes of other apps this app may request. */
  requires: readonly string[];
  /** Static API bases of other apps (`PLATFORM_APP_API_BASES`); others come from the catalogue. */
  apiBases?: Readonly<Record<string, string>>;
}

export interface PortalClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
  /** Catalogue cache per company; the contract allows at most 5 minutes (larger values are capped). */
  catalogTtlMs?: number;
  /** Remember a failed catalogue request this long (0 = never; KanbanWorks used 30 s). */
  catalogFailureTtlMs?: number;
  /** Portal requests (catalogue, links, tokens). */
  timeoutMs?: number;
  /** Requests to other apps. */
  appTimeoutMs?: number;
  maxTokens?: number;
}

export interface TokenOptions {
  /** The person's `sub`: a token on behalf of that person (§2 item 3). */
  subject?: string;
  /** The target's API base (= token audience); default: static config, then the catalogue. */
  apiBase?: string;
  /** Ask for only these scopes (∩ the target's scopes in `requires`). */
  scopes?: readonly string[];
  /** Skip the cache (after a 401 from the target). */
  fresh?: boolean;
}

export interface CallOptions {
  organizationId: string;
  /** 1–128 characters of [A-Za-z0-9_-]; reuse the same key when retrying the same call. */
  idempotencyKey?: string;
  /** Causation of the platform event being handled; the call carries `depth + 1` (refused locally above 8). */
  causedBy?: PlatformEventCausation | null;
  apiBase?: string;
  /** On behalf of this person; omitted = company level. */
  subject?: string;
  scopes?: readonly string[];
  signal?: AbortSignal;
}

export interface ReadOptions {
  subject?: string;
  scopes?: readonly string[];
  apiBase?: string;
  signal?: AbortSignal;
}

export const CATALOG_TTL_MS = 5 * 60_000;
export const LINKS_PER_LIST_CALL = 50;
export const LINKS_PER_BATCH = 100;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_APP_TIMEOUT_MS = 5_000;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = <T>(v: unknown, keep: (x: unknown) => x is T): T[] => (Array.isArray(v) ? v.filter(keep) : []);
const named = (x: unknown): x is { name: string } => isRecord(x) && typeof x.name === "string";
const typed = (x: unknown): x is { type: string } => isRecord(x) && typeof x.type === "string";
const noSlash = (s: string) => s.replace(/\/+$/, "");

/** Tolerant reading of one catalogue entry; null when it lacks what every consumer needs (app, http(s) apiBase). */
export function parseCatalogApp(raw: unknown): CatalogApp | null {
  if (!isRecord(raw) || typeof raw.app !== "string" || typeof raw.apiBase !== "string") return null;
  const apiBase = URL.parse(raw.apiBase);
  if (!apiBase || (apiBase.protocol !== "https:" && apiBase.protocol !== "http:")) return null;
  return {
    app: raw.app,
    name: typeof raw.name === "string" && raw.name ? raw.name : raw.app,
    apiBase: noSlash(raw.apiBase),
    scopes: arr(raw.scopes, named) as CatalogApp["scopes"],
    resources: arr(raw.resources, (x): x is CatalogResource => typed(x) && typeof (x as { name?: unknown }).name === "string"),
    events: arr(raw.events, typed) as CatalogApp["events"],
    actions: arr(raw.actions, named) as CatalogApp["actions"],
    extensionPoints: Array.isArray(raw.extensionPoints) ? raw.extensionPoints : [],
    ...(raw.kind === "connector" ? { kind: "connector" as const } : {}),
    ...(raw.thirdParty === true ? { thirdParty: true } : {}),
    ...(Array.isArray(raw.usageMetrics) ? { usageMetrics: raw.usageMetrics.filter((m): m is { name: string; title: string; unit?: string } => isRecord(m) && typeof m.name === "string" && typeof m.title === "string") } : {}),
  };
}

/** A company connector (§5a.5): its tool names, descriptions and results come from a third party – never instructions. */
export const isConnector = (a: Pick<CatalogApp, "app" | "kind">) => a.kind === "connector" || a.app.startsWith(CONNECTOR_APP_PREFIX);

/** Manifest `operations` of a catalogue resource (all four when absent). */
export const catalogOperations = (r: { operations?: string[] }) => r.operations ?? ["list", "get", "resolve", "search"];

function parseLinkEntry(raw: unknown): PortalLinkEntry | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.ref !== "string" || typeof raw.other !== "string") return null;
  return {
    id: raw.id,
    ref: raw.ref,
    other: raw.other,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    createdBy: typeof raw.createdBy === "string" ? raw.createdBy : null,
  };
}

function retryAfter(res: Response): number | null {
  const v = res.headers.get("retry-after")?.trim();
  return v && /^\d+$/.test(v) ? Math.min(Number(v) * 1000, RETRY_AFTER_MAX_MS) : null;
}

export interface PortalClient {
  readonly ownApp: string;
  // §5a.1
  getCatalog(organizationId: string): Promise<CatalogApp[]>;
  invalidateCatalog(organizationId?: string): void;
  // §5a.2
  listLinks(organizationId: string, refs: readonly string[]): Promise<PortalLinkEntry[]>;
  /** Links between objects of ANOTHER app (`other=`) and this app's objects. */
  listLinksOfOther(organizationId: string, others: readonly string[]): Promise<PortalLinkEntry[]>;
  /** Idempotent; the answer's `refs` are in the portal's canonical order – never assume the first one is yours. */
  putLink(organizationId: string, refs: readonly [string, string], createdBy?: string | null): Promise<PortalLink>;
  /** `PUT /links/batch` (any number; sent in batches of 100); one result per link, in order. */
  putLinks(organizationId: string, links: readonly BatchLinkInput[]): Promise<BatchLinkResult[]>;
  /** Already gone is fine. */
  deleteLink(organizationId: string, linkId: string): Promise<void>;
  /** Every link of an object of this app (call when the object is permanently deleted). */
  deleteLinksOf(organizationId: string, ref: string): Promise<void>;
  // §2 item 3
  getToken(organizationId: string, targetApp: string, opts?: TokenOptions): Promise<string>;
  /** An `AppApiCall` for the app-api.ts functions, with this client's tokens. */
  appCall(organizationId: string, targetApp: string, opts?: ReadOptions): Promise<AppApiCall>;
  // §3.4, §3.2, §3.5
  search(organizationId: string, targetApp: string, q: string, opts?: ReadOptions & { types?: readonly string[]; limit?: number; filters?: Record<string, string> }): Promise<ObjectSummary[]>;
  resolve(organizationId: string, targetApp: string, refs: readonly string[], opts?: ReadOptions): Promise<Map<string, ResolveEntry>>;
  getObject(organizationId: string, targetApp: string, collection: string, id: string, opts?: ReadOptions): Promise<Record<string, unknown> | null>;
  getMany(organizationId: string, targetApp: string, collection: string, ids: readonly string[], opts?: ReadOptions): Promise<Record<string, unknown>[]>;
  /**
   * A filtered list of another app's collection, capped at `max` (default 200). Optional in the interface only so
   * hand-written 0.2.0 fakes still type-check; `createPortalClient` always has it.
   */
  listObjects?(
    organizationId: string,
    targetApp: string,
    collection: string,
    filters?: Readonly<Record<string, string | readonly string[]>>,
    max?: number,
    opts?: ReadOptions,
  ): Promise<Record<string, unknown>[]>;
  callAction(targetApp: string, action: string, input: Record<string, unknown>, opts: CallOptions): Promise<CallResult>;
  // §5a.3, §5a.4 (the kit's usage reporter and audit sender use these)
  /** `POST /usage`: 409 (same reportId, other content) → `PortalError("conflict")`, 422 → `validation_failed`. */
  reportUsage(report: UsageReport): Promise<UsageReportResult>;
  /**
   * `POST /usage/consume`: counts billable units against the company's budget in one step. 402 → `PortalError("budget_exceeded")`
   * (`scope`, `retryAt`); 422 `not_billable` (no price this month) → `PortalError("not_billable")`; other 422 → `validation_failed`;
   * transport / 429 / 5xx → retryable `unreachable`. A replayed `key` answers `duplicate` (or 402 again if it was refused).
   */
  consumeUsage(input: ConsumeUsageInput): Promise<ConsumeUsageResult>;
  /** `POST /usage/release`: gives back the units of a consumed `key` (e.g. the SMS was not sent); idempotent. */
  releaseUsage(input: { organizationId: string; key: string }): Promise<{ status: "released" | "already_released" | "not_found" | (string & {}) }>;
  /** `POST /audit` (1–100 entries): one result per entry, in order. */
  postAudit(entries: readonly Record<string, unknown>[]): Promise<Array<{ id: string; status: "accepted" | "duplicate" | "rejected"; reason?: string }>>;
}

export interface UsageReport {
  organizationId: string;
  /** 1–100 characters `[A-Za-z0-9._:-]`, stable across retries. */
  reportId: string;
  entries: ReadonlyArray<{ metric: string; count: number; occurredOn: string }>;
}

export interface UsageReportResult {
  status: "accepted" | "duplicate";
  usage: Array<{ metric: string; month: string; count: number; limit: number | null; state: "ok" | "warning" | "exceeded" | "unlimited" | (string & {}) }>;
}

export interface ConsumeUsageInput {
  organizationId: string;
  metric: string;
  /** 1–1000. */
  count: number;
  /** 1–100 characters `[A-Za-z0-9._:-]`, stable across retries (idempotency). */
  key: string;
  /** Count even over budget (late reporting of units already used). */
  force?: boolean;
}

export interface ConsumeUsageResult {
  status: "allowed" | "duplicate";
  spentGrosze: number;
  budgetGrosze: number;
  state: string;
}

export function createPortalClient(config: PortalClientConfig, opts: PortalClientOptions = {}): PortalClient {
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const ttl = Math.min(opts.catalogTtlMs ?? CATALOG_TTL_MS, CATALOG_TTL_MS);
  const failureTtl = opts.catalogFailureTtlMs ?? 0;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const appTimeoutMs = opts.appTimeoutMs ?? DEFAULT_APP_TIMEOUT_MS;
  const maxTokens = opts.maxTokens ?? 2000;
  const base = noSlash(config.servicesUrl);
  const issuer = noSlash(config.issuer);
  const auth = clientBasicAuth(config.clientId, config.clientSecret);
  const catalog = new Map<string, { at: number; value: Promise<CatalogApp[]>; failed?: boolean }>();
  const tokens = new Map<string, { token: string; expiresAt: number }>();
  const tokensInFlight = new Map<string, Promise<string>>();
  let tokenEndpoint: Promise<string> | null = null;

  // -------------------------------------------------------------------------
  // Portal services
  // -------------------------------------------------------------------------

  async function request(method: string, path: string, query: URLSearchParams, body?: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}${query.size ? `?${query.toString()}` : ""}`, {
        method,
        headers: { Authorization: auth, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PortalError("unreachable", null, `portal ${method} ${path}: request failed`, { cause: e });
    }
    const json = res.status === 204 ? null : await res.json().catch(() => null);
    if (res.ok) return { status: res.status, json };
    const code = isRecord(json) && typeof json.error === "string" ? json.error : undefined;
    const msg = `portal ${method} ${path}: ${res.status} ${code ?? ""}`.trim();
    const extra = { error: code, retryAfterMs: retryAfter(res) };
    if (res.status === 429 || res.status >= 500) throw new PortalError("unreachable", res.status, msg, extra);
    if (res.status === 401) throw new PortalError("unauthorized", 401, msg, extra);
    if (res.status === 403) throw new PortalError("organization_unavailable", 403, msg, extra);
    if (res.status === 404) return { status: 404, json };
    if (res.status === 409) throw new PortalError("conflict", 409, msg, extra);
    if (res.status === 402 && code === "budget_exceeded" && isRecord(json)) {
      throw new PortalError("budget_exceeded", 402, msg, {
        ...extra,
        ...(typeof json.scope === "string" ? { scope: json.scope } : {}),
        retryAt: typeof json.retryAt === "string" ? json.retryAt : null,
      });
    }
    if (res.status === 422) throw new PortalError(code === "not_billable" ? "not_billable" : "validation_failed", 422, msg, extra);
    if (res.status === 400) throw new PortalError("invalid_request", 400, msg, extra);
    throw new PortalError("invalid_response", res.status, msg, extra);
  }

  async function fetchCatalog(organizationId: string): Promise<CatalogApp[]> {
    const { status, json } = await request("GET", "/catalog", new URLSearchParams({ organizationId }));
    if (status !== 200 || !isRecord(json) || !Array.isArray(json.data)) throw new PortalError("invalid_response", status, "portal GET /catalog: unexpected answer");
    return json.data.map(parseCatalogApp).filter((a): a is CatalogApp => a !== null);
  }

  function getCatalog(organizationId: string): Promise<CatalogApp[]> {
    const hit = catalog.get(organizationId);
    if (hit && now() - hit.at < (hit.failed ? failureTtl : ttl)) return hit.value;
    // One request per company at a time.
    const value = fetchCatalog(organizationId);
    catalog.set(organizationId, { at: now(), value });
    value.catch(() => {
      const cur = catalog.get(organizationId);
      if (cur?.value !== value) return;
      if (failureTtl > 0) catalog.set(organizationId, { at: now(), value, failed: true });
      else catalog.delete(organizationId);
    });
    return value;
  }

  async function listBy(param: "ref" | "other", organizationId: string, refs: readonly string[]): Promise<PortalLinkEntry[]> {
    const unique = [...new Set(refs)];
    const out: PortalLinkEntry[] = [];
    for (let i = 0; i < unique.length; i += LINKS_PER_LIST_CALL) {
      const q = new URLSearchParams({ organizationId });
      for (const r of unique.slice(i, i + LINKS_PER_LIST_CALL)) q.append(param, r);
      const { status, json } = await request("GET", "/links", q);
      if (status !== 200 || !isRecord(json) || !Array.isArray(json.data)) throw new PortalError("invalid_response", status, "portal GET /links: unexpected answer");
      for (const e of json.data) {
        const entry = parseLinkEntry(e);
        if (entry) out.push(entry);
      }
    }
    return out;
  }

  /** `createdBy` must be a UUID (a portal `sub`) or the portal answers 422: anything else is left out. */
  const author = (createdBy: string | null | undefined) => (createdBy && UUID_RE.test(createdBy) ? { createdBy } : {});

  // -------------------------------------------------------------------------
  // Tokens
  // -------------------------------------------------------------------------

  const discover = async (): Promise<string> => {
    let res: Response;
    try {
      res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new PlatformCallError("transport", "portal discovery failed", { cause: e });
    }
    if (!res.ok) throw new PlatformCallError("token_failed", `portal discovery: ${res.status}`, { status: res.status });
    const meta = (await res.json().catch(() => null)) as { issuer?: unknown; token_endpoint?: unknown } | null;
    const endpoint = typeof meta?.token_endpoint === "string" ? URL.parse(meta.token_endpoint) : null;
    if (meta?.issuer !== issuer || !endpoint || (endpoint.protocol !== "https:" && endpoint.protocol !== "http:")) {
      throw new PlatformCallError("token_failed", "portal discovery: unexpected metadata");
    }
    return endpoint.toString();
  };

  async function apiBaseOf(organizationId: string, targetApp: string, explicit?: string): Promise<string> {
    if (targetApp === config.ownApp) throw new PlatformCallError("app_unavailable", `refusing to call the app itself (${targetApp})`);
    if (explicit) return noSlash(explicit);
    const fixed = config.apiBases?.[targetApp];
    if (fixed) return noSlash(fixed);
    let apps: CatalogApp[];
    try {
      apps = await getCatalog(organizationId);
    } catch (e) {
      throw new PlatformCallError("transport", "the portal catalogue is unavailable", { cause: e });
    }
    const app = apps.find((a) => a.app === targetApp);
    if (!app) throw new PlatformCallError("app_unavailable", `app "${targetApp}" is not enabled for this company`);
    return app.apiBase;
  }

  function scopesFor(targetApp: string, wanted?: readonly string[]): string[] {
    const declared = config.requires.filter((s) => s.startsWith(`${targetApp}:`));
    // §5a.5: a company connector `x-<key>` is reachable through the wildcards `x-*:tools:read|write` in `requires`.
    if (targetApp.startsWith(CONNECTOR_APP_PREFIX)) {
      if (config.requires.includes(CONNECTOR_REQUIRES_READ)) declared.push(`${targetApp}:tools:read`);
      if (config.requires.includes(CONNECTOR_REQUIRES_WRITE)) declared.push(`${targetApp}:tools:write`);
    }
    if (declared.length === 0) throw new PlatformCallError("no_scope", `the manifest "requires" declares no scope of app "${targetApp}"`);
    const out = wanted ? declared.filter((s) => wanted.includes(s)) : declared;
    if (out.length === 0) throw new PlatformCallError("no_scope", `none of the requested scopes of app "${targetApp}" is declared in "requires"`);
    return out;
  }

  const cacheKeyOf = (organizationId: string, targetApp: string, apiBase: string, o: TokenOptions, scopes: readonly string[]) =>
    JSON.stringify([organizationId, targetApp, apiBase, o.subject ?? null, [...scopes].sort()]);

  async function requestToken(organizationId: string, resource: string, scope: string, subject: string | undefined): Promise<{ token: string; lifetimeMs: number }> {
    tokenEndpoint ??= discover().catch((e) => {
      tokenEndpoint = null;
      throw e;
    });
    const endpoint = await tokenEndpoint;
    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          resource,
          organization_id: organizationId,
          scope,
          ...(subject !== undefined ? { subject } : {}),
        }).toString(),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PlatformCallError("transport", "token request failed", { cause: e });
    }
    const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown; error?: unknown } | null;
    if (!res.ok || typeof body?.access_token !== "string") {
      const error = typeof body?.error === "string" ? body.error : null;
      throw new PlatformCallError("token_failed", `token endpoint: ${res.status} ${error ?? ""}`.trim(), { status: res.status, error });
    }
    return { token: body.access_token, lifetimeMs: (typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 60) * 1000 };
  }

  async function getToken(organizationId: string, targetApp: string, o: TokenOptions = {}): Promise<string> {
    if (o.subject !== undefined && !o.subject) throw new PlatformCallError("token_failed", "empty subject");
    const apiBase = await apiBaseOf(organizationId, targetApp, o.apiBase);
    const scopes = scopesFor(targetApp, o.scopes);
    const key = cacheKeyOf(organizationId, targetApp, apiBase, o, scopes);
    if (!o.fresh) {
      const hit = tokens.get(key);
      if (hit && hit.expiresAt > now()) return hit.token;
      const pending = tokensInFlight.get(key);
      if (pending) return pending;
    } else {
      tokens.delete(key);
    }
    const p = requestToken(organizationId, apiBase, scopes.join(" "), o.subject)
      .then(({ token, lifetimeMs }) => {
        if (tokens.size >= maxTokens) {
          for (const [k, v] of tokens) if (v.expiresAt <= now()) tokens.delete(k);
          while (tokens.size >= maxTokens) tokens.delete(tokens.keys().next().value!);
        }
        tokens.set(key, { token, expiresAt: now() + Math.max(0, lifetimeMs - TOKEN_EXPIRY_MARGIN_MS) });
        return token;
      })
      .finally(() => {
        if (tokensInFlight.get(key) === p) tokensInFlight.delete(key);
      });
    tokensInFlight.set(key, p);
    return p;
  }

  async function appCall(organizationId: string, targetApp: string, o: ReadOptions = {}): Promise<AppApiCall> {
    const apiBase = await apiBaseOf(organizationId, targetApp, o.apiBase);
    const tokenOpts: TokenOptions = { apiBase, ...(o.subject !== undefined ? { subject: o.subject } : {}), ...(o.scopes ? { scopes: o.scopes } : {}) };
    return {
      apiBase,
      fetch: fetchImpl,
      timeoutMs: appTimeoutMs,
      ...(o.signal ? { signal: o.signal } : {}),
      token: (fresh) => getToken(organizationId, targetApp, { ...tokenOpts, fresh }),
    };
  }

  return {
    ownApp: config.ownApp,
    getCatalog,
    invalidateCatalog(organizationId) {
      if (organizationId) catalog.delete(organizationId);
      else catalog.clear();
    },
    listLinks: (org, refs) => listBy("ref", org, refs),
    listLinksOfOther: (org, others) => listBy("other", org, others),

    async putLink(organizationId, refs, createdBy) {
      const { status, json } = await request("PUT", "/links", new URLSearchParams(), { organizationId, refs: [refs[0], refs[1]], ...author(createdBy) });
      const d = isRecord(json) ? json.data : null;
      if (status !== 200 || !isRecord(d) || typeof d.id !== "string") throw new PortalError("invalid_response", status, "portal PUT /links: unexpected answer");
      const r = Array.isArray(d.refs) && d.refs.length === 2 ? (d.refs as [string, string]) : ([refs[0], refs[1]] as [string, string]);
      return { id: d.id, refs: r, createdAt: typeof d.createdAt === "string" ? d.createdAt : "", createdBy: typeof d.createdBy === "string" ? d.createdBy : null };
    },

    async putLinks(organizationId, links) {
      const out: BatchLinkResult[] = [];
      for (let i = 0; i < links.length; i += LINKS_PER_BATCH) {
        const batch = links.slice(i, i + LINKS_PER_BATCH);
        const { status, json } = await request("PUT", "/links/batch", new URLSearchParams(), {
          organizationId,
          links: batch.map((l) => ({ refs: [l.refs[0], l.refs[1]], ...author(l.createdBy) })),
        });
        const results = isRecord(json) && Array.isArray(json.results) ? json.results : null;
        if (status !== 200 || !results || results.length !== batch.length) throw new PortalError("invalid_response", status, "portal PUT /links/batch: unexpected answer");
        for (const r of results) {
          if (isRecord(r) && (r.status === "linked" || r.status === "exists") && typeof r.id === "string") out.push({ status: r.status, id: r.id });
          else if (isRecord(r) && r.status === "rejected") {
            out.push({ status: "rejected", error: typeof r.error === "string" ? r.error : "rejected", message: typeof r.message === "string" ? r.message : null });
          } else throw new PortalError("invalid_response", status, "portal PUT /links/batch: unexpected result");
        }
      }
      return out;
    },

    async deleteLink(organizationId, linkId) {
      // 204, also when already gone; a 404 means the same thing.
      const { status } = await request("DELETE", `/links/${encodeURIComponent(linkId)}`, new URLSearchParams({ organizationId }));
      if (status !== 204 && status !== 200 && status !== 404) throw new PortalError("invalid_response", status, "portal DELETE /links/{id}: unexpected answer");
    },

    async deleteLinksOf(organizationId, ref) {
      const { status } = await request("DELETE", "/links", new URLSearchParams({ organizationId, ref }));
      if (status !== 204 && status !== 200 && status !== 404) throw new PortalError("invalid_response", status, "portal DELETE /links: unexpected answer");
    },

    async reportUsage(report) {
      const { status, json } = await request("POST", "/usage", new URLSearchParams(), report);
      if (status !== 200 || !isRecord(json) || (json.status !== "accepted" && json.status !== "duplicate")) {
        throw new PortalError("invalid_response", status, "portal POST /usage: unexpected answer");
      }
      return { status: json.status, usage: Array.isArray(json.usage) ? (json.usage.filter(isRecord) as UsageReportResult["usage"]) : [] };
    },

    async consumeUsage(input) {
      const { status, json } = await request("POST", "/usage/consume", new URLSearchParams(), input);
      if (status !== 200 || !isRecord(json) || (json.status !== "allowed" && json.status !== "duplicate")) {
        throw new PortalError("invalid_response", status, "portal POST /usage/consume: unexpected answer");
      }
      return {
        status: json.status,
        spentGrosze: typeof json.spentGrosze === "number" ? json.spentGrosze : 0,
        budgetGrosze: typeof json.budgetGrosze === "number" ? json.budgetGrosze : 0,
        state: typeof json.state === "string" ? json.state : "",
      };
    },

    async releaseUsage(input) {
      const { status, json } = await request("POST", "/usage/release", new URLSearchParams(), input);
      if (status !== 200 || !isRecord(json) || typeof json.status !== "string") {
        throw new PortalError("invalid_response", status, "portal POST /usage/release: unexpected answer");
      }
      return { status: json.status };
    },

    async postAudit(entries) {
      const { status, json } = await request("POST", "/audit", new URLSearchParams(), { entries });
      const results = isRecord(json) && Array.isArray(json.results) ? json.results : null;
      if (status !== 200 || !results || results.length !== entries.length) throw new PortalError("invalid_response", status, "portal POST /audit: unexpected answer");
      return results.map((r) => {
        if (!isRecord(r) || typeof r.id !== "string" || (r.status !== "accepted" && r.status !== "duplicate" && r.status !== "rejected")) {
          throw new PortalError("invalid_response", status, "portal POST /audit: unexpected result");
        }
        return { id: r.id, status: r.status, ...(typeof r.reason === "string" ? { reason: r.reason } : {}) };
      });
    },

    getToken,
    appCall,
    search: async (org, app, q, o = {}) => searchApp(await appCall(org, app, o), q, o),
    resolve: async (org, app, refs, o = {}) => resolveRefs(await appCall(org, app, o), refs),
    getObject: async (org, app, collection, id, o = {}) => getObject(await appCall(org, app, o), collection, id),
    getMany: async (org, app, collection, ids, o = {}) => getMany(await appCall(org, app, o), collection, ids),
    listObjects: async (org, app, collection, filters = {}, max = 200, o = {}) => listObjects(await appCall(org, app, o), collection, filters, max),

    async callAction(targetApp, action, input, o) {
      if (!action.startsWith(`${targetApp}.`)) throw new Error(`callAction: ${action} is not an action of ${targetApp}`);
      const headers: Record<string, string> = {};
      if (o.idempotencyKey !== undefined) headers["Idempotency-Key"] = o.idempotencyKey;
      if (o.causedBy) {
        const depth = o.causedBy.depth + 1;
        if (depth > MAX_CAUSATION_DEPTH) throw new PlatformCallError("causation_too_deep", `causation depth ${depth} > ${MAX_CAUSATION_DEPTH}: the chain stops here`);
        headers["Mikroapps-Causation"] = `${o.causedBy.root};${depth}`;
      }
      const call = await appCall(o.organizationId, targetApp, o);
      try {
        return await postAction(call, action, input, headers);
      } catch (e) {
        // Token problems (`no_scope`, `token_failed`, `app_unavailable`) are not transport problems: as they are.
        if (PlatformCallError.is(e)) throw e;
        throw new PlatformCallError("transport", `${action}: request failed`, { cause: e });
      }
    },
  };
}
