/**
 * Test helpers for apps (and the kit): real access tokens signed by an in-process key, and an in-memory fake portal
 * (discovery, token endpoint, catalogue, link registry, other apps' API). Import only from tests.
 *
 *   const kit = await createPlatformTestKit({ audience: "https://bookworks.test/api/v1" });
 *   const token = await kit.token({ org, scope: "bookworks:bookings:read" });
 *   deps.verifier = kit.verifier;
 */
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { ACCESS_TOKEN_TYP, createTokenVerifier, ORGANIZATION_CLAIM, SUBJECT_TYPE_CLAIM, type SubjectType, type TokenVerifier } from "../platform/token";

export const TEST_ISSUER = "https://portal.test/oidc";

export interface TestTokenOptions {
  org: string;
  scope?: string | readonly string[];
  subjectType?: SubjectType;
  role?: "owner" | "admin" | "member";
  sub?: string;
  clientId?: string;
  /** Seconds; default 300. */
  lifetime?: number;
  audience?: string;
  issuer?: string;
  typ?: string;
  /** Override / add claims. */
  claims?: Record<string, unknown>;
}

export interface PlatformTestKit {
  issuer: string;
  audience: string;
  verifier: TokenVerifier;
  jwks: { keys: JWK[] };
  token(o: TestTokenOptions): Promise<string>;
}

export async function createPlatformTestKit(opts: { audience: string; issuer?: string }): Promise<PlatformTestKit> {
  const issuer = opts.issuer ?? TEST_ISSUER;
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: "key-1", alg: "RS256", use: "sig" };
  const jwks = { keys: [jwk] };
  const verifier = createTokenVerifier({ issuer, audience: opts.audience, keys: createLocalJWKSet(jwks) });
  return {
    issuer,
    audience: opts.audience,
    verifier,
    jwks,
    async token(o) {
      const subjectType = o.subjectType ?? "service";
      const scope = typeof o.scope === "string" ? o.scope : (o.scope ?? []).join(" ");
      const sub = o.sub ?? (subjectType === "service" ? `key_${crypto.randomUUID()}` : crypto.randomUUID());
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        client_id: o.clientId ?? (subjectType === "user" ? `mcp_${crypto.randomUUID()}` : sub),
        scope,
        [SUBJECT_TYPE_CLAIM]: subjectType,
        [ORGANIZATION_CLAIM]: { id: o.org, ...(subjectType === "user" ? { role: o.role ?? "member" } : {}) },
        ...o.claims,
      })
        .setProtectedHeader({ alg: "RS256", kid: "key-1", typ: o.typ ?? ACCESS_TOKEN_TYP })
        .setIssuer(o.issuer ?? issuer)
        .setAudience(o.audience ?? opts.audience)
        .setSubject(sub)
        .setIssuedAt(now)
        .setExpirationTime(now + (o.lifetime ?? 300))
        .setJti(crypto.randomUUID())
        .sign(privateKey);
    },
  };
}

export * from "./smsworks";

// ---------------------------------------------------------------------------
// Fake portal
// ---------------------------------------------------------------------------

export const FAKE_PORTAL = "https://portal.fake";
export const FAKE_ISSUER = `${FAKE_PORTAL}/oidc`;
export const FAKE_SERVICES = `${FAKE_PORTAL}/api/platform/v1`;

export interface FakeApp {
  app: string;
  name: string;
  apiBase: string;
  scopes: Array<{ name: string; access: "read" | "write"; title?: string }>;
  resources: Array<{ type: string; name: string; collection?: string; title?: string; readScope?: string; operations?: string[] }>;
  /** Published in the catalogue as given (`name`, `title`, `effect`, `scope`, `input`, `resource`, `output`…). */
  actions?: Array<{ name: string; scope?: string; effect?: string; [key: string]: unknown }>;
  /** Manifest `events` published in the catalogue (automation editors read them). */
  events?: Array<{ type: string; version?: number; [key: string]: unknown }>;
  /**
   * Answers of the app's API. Without it the fake answers from `objects` / `records` / `onAction` (built-in
   * `resolve`, `search`, `GET /{collection}/{id}`, `GET /{collection}?id=…`, `POST /actions/{name}`); else 404.
   * A `handle` that returns `undefined` falls through to the built-in answers.
   */
  handle?(req: Request, path: string, token: FakeToken): Promise<Response | undefined> | Response | undefined;
  /** Summaries for the built-in `resolve` / `search`; `visibleTo` = the `sub`s that may see it (company tokens: none). */
  objects?: FakeObject[];
  /** Full objects for `GET {apiBase}/{collection}/{id}` keyed `collection/id` (same `visibleTo` rule via `objects`). */
  records?: Record<string, Record<string, unknown>>;
  /** Answers `POST {apiBase}/actions/{name}` (default 404); every call is logged in `calls`. */
  onAction?(call: FakeActionCall): { status: number; body: unknown; headers?: Record<string, string> } | Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;
  /** Action calls received (filled by the fake). */
  calls?: FakeActionCall[];
  /** `connector`: a company connector (§5a.5, `x-<key>`). */
  kind?: "connector";
  /**
   * `down`: transport error; `timeout`: never answers until the request is aborted; `no_access`: 403 no_access;
   * `401once`: the app's first authenticated request is answered 401 (a revoked / rotated token).
   */
  mode?: "ok" | "down" | "timeout" | "no_access" | "401once";
  /**
   * `false`: the app is not enabled for the company – left out of the catalogue, the token endpoint answers
   * `400 invalid_target` for it, and requests with an earlier token get `403 organization_unavailable`. Default true.
   */
  enabled?: boolean;
}

/** A resolve / search entry of the built-in answers. */
export interface FakeObject {
  ref: string;
  type?: string;
  title?: string;
  subtitle?: string | null;
  status?: string | null;
  url?: string;
  updatedAt?: string;
  /** `sub`s that may see it; undefined = everyone (and company-level tokens). */
  visibleTo?: string[];
}

export interface FakeActionCall {
  action: string;
  input: Record<string, unknown>;
  idempotencyKey: string | null;
  causation: string | null;
  token: FakeToken;
}

export interface FakeToken {
  token: string;
  organizationId: string;
  resource: string;
  scope: string;
  subject: string | null;
}

export interface FakePortal {
  fetch: typeof fetch;
  apps: FakeApp[];
  links: Array<{ id: string; organizationId: string; refs: [string, string]; createdAt: string; createdBy: string | null }>;
  tokens: FakeToken[];
  /** Every request with its headers (Idempotency-Key, Mikroapps-Causation, Authorization…) and body text. */
  requests: Array<{ method: string; url: string; headers: Record<string, string>; body: string }>;
  /**
   * Organizations the token endpoint knows: when non-empty, a token for any other organization is
   * `400 invalid_target` (default empty = every organization).
   */
  organizations: Set<string>;
  /**
   * Active members per organization: when an organization has an entry, a token with `subject` outside it is
   * `400 invalid_target` (§2 item 3 "on behalf of a person").
   */
  members: Map<string, Set<string>>;
  /** Fail the next portal-services requests with this status. */
  failNext(status: number, times?: number): void;
  /** Fail the next token requests with this status (4xx → `invalid_target`, 5xx → `server_error`). */
  failTokenNext(status: number, times?: number): void;
  /** Accepted (not duplicate) usage reports, as received (§5a.3). */
  usageReports: Array<{ organizationId: string; reportId: string; entries: Array<{ metric: string; count: number; occurredOn: string }> }>;
  /** Totals per `${organizationId}|${metric}|${YYYY-MM}`. */
  usageTotals: Map<string, number>;
  /** Monthly limits per metric (state in the answer); absent = unlimited. */
  usageLimits: Map<string, number>;
  /** Accepted audit entries (§5a.4). */
  auditEntries: Array<Record<string, unknown>>;
  /** Companies answered as `organization_unavailable` (usage: 403; audit: rejected). */
  unavailableOrganizations: Set<string>;
  /** Usage metrics the app declared (default: any `{ownApp}.…`). */
  declaredMetrics: Set<string> | null;
  /**
   * Billable metrics (`POST /usage/consume`, §5a.3): integer grosze per unit this month. A metric without a price is
   * `422 not_billable`.
   */
  usagePrices: Map<string, number>;
  /**
   * Monthly budgets in grosze, the same for every company: `"total"` (all billable metrics together; default 100000)
   * and optionally a metric key for the metric's own budget. Without `"total"` the total is not limited.
   */
  usageBudgets: Map<string, number>;
  /** Grosze spent per `${organizationId}|${YYYY-MM}|${scope}` (scope `total` or a metric key). */
  usageSpent: Map<string, number>;
  /** Consumptions by `key`, as stored by the portal (`refused` = answered 402; `released` after `POST /usage/release`). */
  usageConsumptions: Map<string, { organizationId: string; metric: string; count: number; month: string; grosze: number; status: "allowed" | "refused" | "released" }>;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export function createFakePortal(opts: {
  apps: FakeApp[];
  ownApp: string;
  /** With both set, the token endpoint and the services check the Basic credentials (401 invalid_client). */
  clientId?: string;
  clientSecret?: string;
  usageMetrics?: readonly string[];
  /** Prices (grosze per unit) of billable metrics for `POST /usage/consume`; see `FakePortal.usagePrices`. */
  usagePrices?: Record<string, number>;
  now?: () => Date;
  organizations?: readonly string[];
  members?: Record<string, readonly string[]>;
}): FakePortal {
  const portal: FakePortal = {
    fetch: undefined as never,
    apps: opts.apps,
    links: [],
    tokens: [],
    requests: [],
    organizations: new Set(opts.organizations ?? []),
    members: new Map(Object.entries(opts.members ?? {}).map(([k, v]) => [k, new Set(v)])),
    failNext,
    failTokenNext,
    usageReports: [],
    usageTotals: new Map(),
    usageLimits: new Map(),
    auditEntries: [],
    unavailableOrganizations: new Set(),
    declaredMetrics: opts.usageMetrics ? new Set(opts.usageMetrics) : null,
    usagePrices: new Map(Object.entries(opts.usagePrices ?? {})),
    usageBudgets: new Map([["total", 100_000]]),
    usageSpent: new Map(),
    usageConsumptions: new Map(),
  };
  const reportHashes = new Map<string, string>();
  const auditOwners = new Map<string, string>();
  let failures: Array<number> = [];
  const once401 = new Set<string>();
  function failNext(status: number, times = 1) {
    failures.push(...Array.from({ length: times }, () => status));
  }
  const tokenFailures: number[] = [];
  function failTokenNext(status: number, times = 1) {
    tokenFailures.push(...Array.from({ length: times }, () => status));
  }
  const appOfRef = (ref: string) => /^mikroapps:\/\/([a-z][a-z0-9_-]*)\//.exec(ref)?.[1] ?? null;

  portal.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const bodyText = req.method === "GET" || req.method === "HEAD" ? "" : await req.clone().text();
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => void (headers[k] = v));
    portal.requests.push({ method: req.method, url: req.url, headers, body: bodyText });
    const form = (v: string) => new URLSearchParams({ v }).toString().slice(2);
    const basicOk =
      opts.clientId === undefined || opts.clientSecret === undefined || req.headers.get("authorization") === `Basic ${Buffer.from(`${form(opts.clientId)}:${form(opts.clientSecret)}`).toString("base64")}`;
    if (req.url === `${FAKE_ISSUER}/.well-known/openid-configuration`) {
      return json({ issuer: FAKE_ISSUER, token_endpoint: `${FAKE_ISSUER}/token`, jwks_uri: `${FAKE_ISSUER}/jwks` });
    }
    if (req.url === `${FAKE_ISSUER}/token`) {
      if (!basicOk) return json({ error: "invalid_client" }, 401);
      const tokenStatus = tokenFailures.shift();
      if (tokenStatus) return json({ error: tokenStatus === 429 ? "rate_limited" : tokenStatus >= 500 ? "server_error" : "invalid_target" }, tokenStatus);
      const params = new URLSearchParams(bodyText);
      const resource = params.get("resource") ?? "";
      const organizationId = params.get("organization_id") ?? "";
      const subject = params.get("subject");
      if (!organizationId) return json({ error: "invalid_request" }, 400);
      const app = portal.apps.find((a) => a.apiBase === resource);
      if (!app || app.app === opts.ownApp || app.enabled === false) return json({ error: "invalid_target" }, 400);
      if (portal.organizations.size > 0 && !portal.organizations.has(organizationId)) return json({ error: "invalid_target" }, 400);
      const members = portal.members.get(organizationId);
      if (subject !== null && members && !members.has(subject)) return json({ error: "invalid_target" }, 400);
      const t: FakeToken = {
        token: `tok_${portal.tokens.length + 1}`,
        organizationId,
        resource,
        scope: params.get("scope") ?? "",
        subject,
      };
      portal.tokens.push(t);
      return json({ access_token: t.token, token_type: "Bearer", expires_in: 600 });
    }
    if (req.url.startsWith(FAKE_SERVICES)) {
      if (!basicOk) return json({ error: "invalid_client" }, 401);
      const status = failures.shift();
      if (status) return json({ error: status === 429 ? "rate_limited" : "server_error" }, status, status === 429 ? { "retry-after": "7" } : {});
      return services(req, url);
    }
    const app = portal.apps.find((a) => req.url.startsWith(`${a.apiBase}/`));
    if (app) {
      if (app.mode === "down") throw new TypeError("fetch failed");
      if (app.mode === "timeout") {
        const signal = init?.signal ?? req.signal;
        await new Promise<never>((_, reject) => {
          const abort = () => reject(signal?.reason ?? new DOMException("aborted", "AbortError"));
          if (signal?.aborted) abort();
          signal?.addEventListener("abort", abort, { once: true });
        });
      }
      const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
      const token = portal.tokens.find((t) => t.token === bearer && t.resource === app.apiBase);
      if (!token) return json({ error: "invalid_token" }, 401);
      if (app.mode === "401once" && !once401.has(app.app)) {
        once401.add(app.app);
        return json({ error: "invalid_token" }, 401);
      }
      if (app.mode === "no_access") return json({ error: "no_access" }, 403);
      if (app.enabled === false) return json({ error: "organization_unavailable" }, 403);
      const path = req.url.slice(app.apiBase.length);
      const own = app.handle ? await app.handle(req, path, token) : undefined;
      return own ?? builtin(app, req, path, token, bodyText);
    }
    throw new TypeError(`fake portal: no route for ${req.method} ${req.url}`);
  }) as typeof fetch;

  async function services(req: Request, url: URL): Promise<Response> {
    const path = url.pathname.slice(new URL(FAKE_SERVICES).pathname.length);
    const org = url.searchParams.get("organizationId");
    if (req.method === "GET" && path === "/catalog") {
      return json({
        data: portal.apps.filter((a) => a.enabled !== false).map((a) => ({
          app: a.app,
          name: a.name,
          apiBase: a.apiBase,
          scopes: a.scopes,
          resources: a.resources,
          events: a.events ?? [],
          actions: a.actions ?? [],
          ...(a.kind ? { kind: a.kind, thirdParty: true } : {}),
        })),
      });
    }
    if (req.method === "GET" && path === "/links") {
      const refs = url.searchParams.getAll("ref");
      const others = url.searchParams.getAll("other");
      const out = portal.links
        .filter((l) => l.organizationId === org)
        .flatMap((l) => {
          const [a, b] = l.refs;
          const pairs: Array<[string, string]> = [
            [a, b],
            [b, a],
          ];
          return pairs
            .filter(([mine, other]) => (refs.length ? refs.includes(mine) : others.includes(other) && appOfRef(mine) === opts.ownApp))
            .map(([mine, other]) => ({ id: l.id, ref: mine, other, createdAt: l.createdAt, createdBy: l.createdBy }));
        });
      return json({ data: out });
    }
    const put = (body: { refs?: unknown; createdBy?: unknown }, organizationId: string) => {
      const refs = body.refs as [string, string];
      if (!Array.isArray(refs) || refs.length !== 2 || refs[0] === refs[1]) return { error: "validation_failed" as const };
      const sorted = [...refs].sort() as [string, string];
      const existing = portal.links.find((l) => l.organizationId === organizationId && l.refs[0] === sorted[0] && l.refs[1] === sorted[1]);
      if (existing) return { link: existing, existed: true };
      const link = { id: crypto.randomUUID(), organizationId, refs: sorted, createdAt: new Date().toISOString(), createdBy: typeof body.createdBy === "string" ? body.createdBy : null };
      portal.links.push(link);
      return { link, existed: false };
    };
    if (req.method === "PUT" && path === "/links") {
      const body = (await req.json()) as { organizationId: string; refs: unknown; createdBy?: unknown };
      const r = put(body, body.organizationId);
      if ("error" in r) return json({ error: r.error }, 422);
      return json({ data: { id: r.link!.id, refs: r.link!.refs, createdAt: r.link!.createdAt, createdBy: r.link!.createdBy } });
    }
    if (req.method === "PUT" && path === "/links/batch") {
      const body = (await req.json()) as { organizationId: string; links: Array<{ refs: unknown; createdBy?: unknown }> };
      return json({
        results: body.links.map((l) => {
          const r = put(l, body.organizationId);
          return "error" in r ? { status: "rejected", error: r.error, message: "invalid pair" } : { status: r.existed ? "exists" : "linked", id: r.link!.id };
        }),
      });
    }
    if (req.method === "DELETE" && path.startsWith("/links/")) {
      const id = decodeURIComponent(path.slice("/links/".length));
      portal.links = portal.links.filter((l) => l.id !== id);
      return new Response(null, { status: 204 });
    }
    if (req.method === "DELETE" && path === "/links") {
      const ref = url.searchParams.get("ref");
      portal.links = portal.links.filter((l) => !(l.organizationId === org && l.refs.includes(ref!)));
      return new Response(null, { status: 204 });
    }
    if (req.method === "POST" && path === "/usage") return usage((await req.json().catch(() => null)) as Record<string, unknown> | null);
    if (req.method === "POST" && path === "/usage/consume") return consume((await req.json().catch(() => null)) as Record<string, unknown> | null);
    if (req.method === "POST" && path === "/usage/release") return release((await req.json().catch(() => null)) as Record<string, unknown> | null);
    if (req.method === "POST" && path === "/audit") return audit((await req.json().catch(() => null)) as Record<string, unknown> | null);
    return json({ error: "not_found" }, 404);
  }

  /** The built-in answers of a fake app (see `FakeApp.handle`). */
  async function builtin(app: FakeApp, req: Request, path: string, token: FakeToken, bodyText: string): Promise<Response> {
    const url = new URL(req.url);
    const sees = (o: FakeObject) => !o.visibleTo || (token.subject !== null && o.visibleTo.includes(token.subject));
    const objects = app.objects ?? [];
    const summary = (o: FakeObject) => {
      const { visibleTo: _v, ...rest } = o;
      void _v;
      return { type: o.type ?? o.ref.split("/").slice(2, 4).join("."), title: o.title ?? o.ref, ...rest };
    };
    if (req.method === "POST" && path.startsWith("/actions/")) {
      const call: FakeActionCall = {
        action: decodeURIComponent(path.slice("/actions/".length)),
        input: (bodyText ? JSON.parse(bodyText) : {}) as Record<string, unknown>,
        idempotencyKey: req.headers.get("idempotency-key"),
        causation: req.headers.get("mikroapps-causation"),
        token,
      };
      (app.calls ??= []).push(call);
      if (!app.onAction) return json({ error: "not_found" }, 404);
      const r = await app.onAction(call);
      return json(r.body, r.status, r.headers);
    }
    if (req.method !== "GET") return json({ error: "not_found" }, 404);
    if (url.pathname.endsWith("/resolve")) {
      return json({
        data: url.searchParams.getAll("ref").map((ref) => {
          const o = objects.find((x) => x.ref === ref);
          return o && sees(o) ? summary(o) : { ref, error: "not_found" };
        }),
      });
    }
    if (url.pathname.endsWith("/search")) {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const types = url.searchParams.getAll("type");
      const limit = Number(url.searchParams.get("limit") ?? "10");
      const hits = objects.filter((o) => sees(o) && (o.title ?? "").toLowerCase().includes(q) && (types.length === 0 || types.includes(summary(o).type)));
      return json({ data: hits.slice(0, limit).map(summary) });
    }
    const segs = url.pathname.slice(new URL(app.apiBase).pathname.replace(/\/+$/, "").length).split("/").filter(Boolean);
    const visibleRecord = (collection: string, id: string) => {
      const rec = app.records?.[`${collection}/${id}`];
      if (!rec) return null;
      const o = objects.find((x) => x.ref.endsWith(`/${id}`));
      return o && !sees(o) ? null : rec;
    };
    if (segs.length === 2) {
      const rec = visibleRecord(segs[0]!, segs[1]!);
      return rec ? json({ data: rec }) : json({ error: "not_found" }, 404);
    }
    if (segs.length === 1) {
      const ids = url.searchParams.getAll("id");
      const all = Object.keys(app.records ?? {})
        .filter((k) => k.startsWith(`${segs[0]}/`))
        .map((k) => k.slice(segs[0]!.length + 1))
        .filter((id) => ids.length === 0 || ids.includes(id))
        .map((id) => visibleRecord(segs[0]!, id))
        .filter((r): r is Record<string, unknown> => r !== null);
      return json({ data: all, nextCursor: null });
    }
    return json({ error: "not_found" }, 404);
  }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const nowOf = () => opts.now?.() ?? new Date();
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

  /** `POST /usage` with the portal's rules (integration guide §16.2). */
  function usage(body: Record<string, unknown> | null): Response {
    if (!isObj(body)) return json({ error: "invalid_request", message: "body must be a JSON object" }, 400);
    const org = body.organizationId;
    if (typeof org !== "string" || !UUID.test(org)) return json({ error: "invalid_request", message: "organizationId" }, 400);
    if (typeof body.reportId !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(body.reportId)) return json({ error: "invalid_request", message: "reportId" }, 400);
    if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 100) return json({ error: "invalid_request", message: "entries" }, 400);
    if (portal.unavailableOrganizations.has(org)) return json({ error: "organization_unavailable" }, 403);
    const now = nowOf();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
    const details: Array<{ path: string; message: string }> = [];
    const entries: Array<{ metric: string; count: number; occurredOn: string }> = [];
    body.entries.forEach((e: unknown, i: number) => {
      if (!isObj(e)) return details.push({ path: `/entries/${i}`, message: "must be an object" });
      const declared = portal.declaredMetrics ? portal.declaredMetrics.has(String(e.metric)) : true;
      if (typeof e.metric !== "string" || !e.metric.startsWith(`${opts.ownApp}.`) || !declared) details.push({ path: `/entries/${i}/metric`, message: "not a declared metric of the app" });
      if (typeof e.count !== "number" || !Number.isInteger(e.count) || e.count < 1 || e.count > 10_000_000) details.push({ path: `/entries/${i}/count`, message: "1–10000000" });
      if (typeof e.occurredOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.occurredOn) || e.occurredOn < from || e.occurredOn > to) details.push({ path: `/entries/${i}/occurredOn`, message: `${from}…${to}` });
      entries.push({ metric: String(e.metric), count: Number(e.count), occurredOn: String(e.occurredOn) });
      return undefined;
    });
    if (details.length) return json({ error: "validation_failed", message: `${details[0]!.path} ${details[0]!.message}`, details }, 422);
    const hash = JSON.stringify({ org, entries });
    const prior = reportHashes.get(body.reportId);
    let status: "accepted" | "duplicate" = "accepted";
    if (prior !== undefined) {
      if (prior !== hash) return json({ error: "idempotency_conflict", message: "this reportId was already used for a different report" }, 409);
      status = "duplicate";
    } else {
      reportHashes.set(body.reportId, hash);
      portal.usageReports.push({ organizationId: org, reportId: body.reportId, entries });
      for (const e of entries) {
        const k = `${org}|${e.metric}|${e.occurredOn.slice(0, 7)}`;
        portal.usageTotals.set(k, (portal.usageTotals.get(k) ?? 0) + e.count);
      }
    }
    const month = now.toISOString().slice(0, 7);
    return json({
      status,
      usage: [...new Set(entries.map((e) => e.metric))].map((metric) => {
        const count = portal.usageTotals.get(`${org}|${metric}|${month}`) ?? 0;
        const limit = portal.usageLimits.get(metric) ?? null;
        const state = limit === null ? "unlimited" : count >= limit ? "exceeded" : count >= limit * 0.8 ? "warning" : "ok";
        return { metric, month, count, limit, state };
      }),
    });
  }

  const KEY = /^[A-Za-z0-9._:-]{1,100}$/;
  const monthOf = (d: Date) => d.toISOString().slice(0, 7);
  const nextMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
  const spentOf = (org: string, month: string, scope: string) => portal.usageSpent.get(`${org}|${month}|${scope}`) ?? 0;
  const budgetState = (spent: number, budget: number | undefined) =>
    budget === undefined ? "ok" : spent >= budget ? "exceeded" : spent >= budget * 0.8 ? "warning" : "ok";

  /** `POST /usage/consume` with the portal's rules (contract §5a.3, integration guide §16.4). */
  function consume(body: Record<string, unknown> | null): Response {
    if (!isObj(body)) return json({ error: "invalid_request", message: "body must be a JSON object" }, 400);
    const org = body.organizationId;
    if (typeof org !== "string" || !UUID.test(org)) return json({ error: "invalid_request", message: "organizationId" }, 400);
    if (typeof body.key !== "string" || !KEY.test(body.key)) return json({ error: "invalid_request", message: "key" }, 400);
    if (body.force !== undefined && typeof body.force !== "boolean") return json({ error: "invalid_request", message: "force" }, 400);
    if (portal.unavailableOrganizations.has(org)) return json({ error: "organization_unavailable" }, 403);
    const metric = body.metric;
    const count = body.count;
    const declared = typeof metric === "string" && metric.startsWith(`${opts.ownApp}.`) && (portal.declaredMetrics ? portal.declaredMetrics.has(metric) : true);
    if (!declared) return json({ error: "validation_failed", message: "/metric not a declared metric of the app", details: [{ path: "/metric", message: "not a declared metric of the app" }] }, 422);
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 1000) return json({ error: "validation_failed", message: "/count 1–1000", details: [{ path: "/count", message: "1–1000" }] }, 422);
    const price = portal.usagePrices.get(metric);
    if (price === undefined) return json({ error: "not_billable", message: `${metric} has no price this month` }, 422);
    const now = nowOf();
    const month = monthOf(now);
    const total = portal.usageBudgets.get("total");
    const answer = (status: "allowed" | "duplicate", c: { month: string; count: number }) => {
      const spent = spentOf(org, month, "total");
      return json({ status, metric, month: c.month, count: c.count, spentGrosze: spent, budgetGrosze: total ?? 0, state: budgetState(spent, total) });
    };
    const add = (m: string, grosze: number) => {
      for (const scope of ["total", metric]) portal.usageSpent.set(`${org}|${m}|${scope}`, spentOf(org, m, scope) + grosze);
    };
    const hit = (cost: number): string | null => {
      if (total !== undefined && spentOf(org, month, "total") + cost > total) return "total";
      const own = portal.usageBudgets.get(metric);
      if (own !== undefined && spentOf(org, month, metric) + cost > own) return metric;
      return null;
    };
    const refuse = (scope: string) =>
      json({ error: "budget_exceeded", scope, spentGrosze: spentOf(org, month, scope), budgetGrosze: portal.usageBudgets.get(scope) ?? 0, retryAt: nextMonth(now) }, 402);
    const prior = portal.usageConsumptions.get(body.key);
    if (prior) {
      if (prior.organizationId !== org || prior.metric !== metric || prior.count !== count) {
        return json({ error: "idempotency_conflict", message: "this key was already used for another operation" }, 409);
      }
      if (prior.status !== "refused") return answer("duplicate", prior);
      if (body.force !== true) return refuse(hit(prior.count * price) ?? "total");
      // A forced replay of a refusal: the operation was performed – count it once, in the current month.
      Object.assign(prior, { status: "allowed", month, grosze: count * price });
      add(month, prior.grosze);
      return answer("allowed", prior);
    }
    const cost = count * price;
    const scope = body.force === true ? null : hit(cost);
    if (scope !== null) {
      portal.usageConsumptions.set(body.key, { organizationId: org, metric, count, month, grosze: cost, status: "refused" });
      return refuse(scope);
    }
    const stored = { organizationId: org, metric, count, month, grosze: cost, status: "allowed" as const };
    portal.usageConsumptions.set(body.key, stored);
    add(month, cost);
    return answer("allowed", stored);
  }

  /** `POST /usage/release` with the portal's rules (contract §5a.3, integration guide §16.4). */
  function release(body: Record<string, unknown> | null): Response {
    if (!isObj(body)) return json({ error: "invalid_request", message: "body must be a JSON object" }, 400);
    const org = body.organizationId;
    if (typeof org !== "string" || !UUID.test(org)) return json({ error: "invalid_request", message: "organizationId" }, 400);
    if (typeof body.key !== "string" || !KEY.test(body.key)) return json({ error: "invalid_request", message: "key" }, 400);
    const c = portal.usageConsumptions.get(body.key);
    if (!c || c.organizationId !== org || c.status === "refused" || c.month !== monthOf(nowOf())) return json({ status: "not_found" });
    if (c.status === "released") return json({ status: "already_released" });
    c.status = "released";
    for (const scope of ["total", c.metric]) portal.usageSpent.set(`${org}|${c.month}|${scope}`, Math.max(0, spentOf(org, c.month, scope) - c.grosze));
    return json({ status: "released" });
  }

  /** `POST /audit` with the portal's rules (integration guide §17). */
  function audit(body: Record<string, unknown> | null): Response {
    const items = isObj(body) ? body.entries : null;
    if (!Array.isArray(items) || items.length < 1 || items.length > 100) return json({ error: "invalid_request", message: "entries" }, 400);
    for (const it of items) if (!isObj(it) || typeof it.id !== "string" || !UUID.test(it.id)) return json({ error: "invalid_request", message: "entry id" }, 400);
    const now = nowOf().getTime();
    const results = (items as Array<Record<string, unknown>>).map((e) => {
      const id = String(e.id);
      const owner = auditOwners.get(id.toLowerCase());
      if (owner !== undefined) return owner === opts.ownApp ? { id, status: "duplicate" } : { id, status: "rejected", reason: "id_conflict" };
      const actor = e.actor as Record<string, unknown> | undefined;
      const at = typeof e.occurredAt === "string" && /Z$/.test(e.occurredAt) ? Date.parse(e.occurredAt) : NaN;
      const summary = typeof e.summary === "string" ? e.summary.trim() : "";
      const validActor =
        isObj(actor) &&
        ["user", "service", "app", "automation", "system"].includes(String(actor.type)) &&
        (actor.type !== "user" || (typeof actor.sub === "string" && UUID.test(actor.sub))) &&
        (actor.type !== "service" || (typeof actor.clientId === "string" && /^key_[0-9a-f-]{36}$/i.test(actor.clientId))) &&
        (actor.type !== "app" || typeof actor.clientId === "string") &&
        (actor.type !== "automation" || (typeof actor.label === "string" && actor.label.trim().length > 0));
      const valid =
        Number.isFinite(at) &&
        typeof e.organizationId === "string" &&
        UUID.test(e.organizationId) &&
        typeof e.action === "string" &&
        /^[a-z][a-z0-9-]{1,38}[a-z0-9]\.[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$/.test(e.action) &&
        summary.length >= 1 &&
        summary.length <= 300 &&
        (e.via === undefined || ["panel", "api", "mcp", "automation"].includes(String(e.via))) &&
        (e.causationRoot === undefined || (typeof e.causationRoot === "string" && UUID.test(e.causationRoot))) &&
        validActor;
      if (!valid) return { id, status: "rejected", reason: "invalid_entry" };
      if (!String(e.action).startsWith(`${opts.ownApp}.`)) return { id, status: "rejected", reason: "action_not_owned" };
      if (e.subject !== undefined && e.subject !== null && !String(e.subject).startsWith(`mikroapps://${opts.ownApp}/`)) return { id, status: "rejected", reason: "invalid_subject" };
      if (at < now - 30 * 86_400_000 || at > now + 5 * 60_000) return { id, status: "rejected", reason: "invalid_time" };
      if (portal.unavailableOrganizations.has(String(e.organizationId))) return { id, status: "rejected", reason: "organization_unavailable" };
      auditOwners.set(id.toLowerCase(), opts.ownApp);
      portal.auditEntries.push(e);
      return { id, status: "accepted" };
    });
    return json({ results });
  }

  return portal;
}

/** Clears pending failures – handy between tests. */
export const resetFakePortal = (p: FakePortal) => {
  p.links = [];
  p.tokens = [];
  p.requests = [];
  p.usageReports = [];
  p.usageTotals.clear();
  p.usageSpent.clear();
  p.usageConsumptions.clear();
  p.auditEntries = [];
};
