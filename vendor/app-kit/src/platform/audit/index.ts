/**
 * The company audit log (contract §5a.4, integration guide §17): the app writes an entry for every change made
 * through its API (API keys, app → app tokens, the MCP gateway), by automations, and for security-relevant changes in
 * its own panel; a sender hands them to the portal.
 *
 *   const audit = createAuditRecorder({ table: platformAuditOutbox, tenantKey: "tenantId" }, { app: "bookworks" });
 *   await audit.record(tx, tenantId, { action: "bookworks.booking.cancel", subject: ref, summary: "Anulowano rezerwację…",
 *     ...auditActorFromPrincipal(principal) });                       // in the business transaction, never throws
 *   const sender = createAuditSender({ db, outbox: spec, tenants, config: auditSenderConfigFromEnv() });
 *   await sender.runLoop({ signal });
 *
 * Recording is fail-safe: the entry is validated against the portal's rules first (an entry the portal would reject is
 * logged and skipped – or normalised: summaries and labels become one line and are cut to their limits), inserted in a
 * SAVEPOINT of the caller's transaction, and any failure is logged, never thrown. Backlog is bounded: while a tenant
 * has `maxPending` (default 10 000) unsent entries, new entries of that tenant are dropped and logged – the oldest
 * entries (the start of the story) are kept; a portal outage longer than the backlog loses the newest entries, never
 * the business change.
 *
 * Sending follows the events outbox (§5.1 rules, which §17 adopts): per tenant in `occurredAt` order (insert order on
 * ties), batches of ≤ 100 and ≤ 256 KiB; `accepted` / `duplicate` → sent; `rejected` → kept with its reason, never
 * retried; any other answer (`400`/`401` – logged as operator errors, `429` + Retry-After, `5xx`, transport, abort)
 * keeps the whole batch pending with backoff; one sender per tenant (advisory lock). Entries older than the portal's
 * 30-day window are marked `rejected` (`invalid_time`) locally instead of being sent. Retention: sent 7 days,
 * rejected 90 days.
 */
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, uuid, type PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { clientBasicAuth } from "../basic-auth";
import { clientCredentialsFromEnv, servicesUrlFromEnv } from "../config";
import { column, isTransaction, tryAdvisoryXactLock, type AnyPgDatabase, type KeyedTable, type TenantTableSpec } from "../db";
import { ACTION_NAME_RE } from "../manifest";
import type { BasePrincipal } from "../principal";
import { parseRef, UUID_RE } from "../refs";

export const AUDIT_PATH = "/audit";
export const MAX_AUDIT_BATCH = 100;
export const MAX_AUDIT_BATCH_BYTES = 256 * 1024;
export const MAX_AUDIT_ENTRY_BYTES = 4 * 1024;
export const MAX_SUMMARY_LENGTH = 300;
export const MAX_LABEL_LENGTH = 120;
export const AUDIT_MAX_AGE_DAYS = 30;
export const DEFAULT_MAX_PENDING = 10_000;
export const AUDIT_SENT_RETENTION_DAYS = 7;
export const AUDIT_REJECTED_RETENTION_DAYS = 90;

export type AuditActorType = "user" | "service" | "app" | "automation" | "system";
export type AuditVia = "panel" | "api" | "mcp" | "automation";

export interface AuditActor {
  type: AuditActorType;
  /** A person's portal `sub` (UUID). Required for `user`. */
  sub?: string;
  /** The token's `client_id` (required for `service` = `key_<uuid>` and `app`). */
  clientId?: string;
  /** ≤ 120 characters; required for `automation` (the rule's name). */
  label?: string;
}

export interface AuditEntryInput {
  /** `{app}.{resource}.{verb}` of THIS app. */
  action: string;
  /** A ref of THIS app. */
  subject?: string | null;
  /** Polish, one line, 1–300 characters; only what the action implies – never contact data, contents or secrets. */
  summary: string;
  actor: AuditActor;
  via?: AuditVia | null;
  /** Root of the event chain that triggered the change (§13). */
  causationRoot?: string | null;
  occurredAt?: Date;
}

// ---------------------------------------------------------------------------
// Actor / via helpers
// ---------------------------------------------------------------------------

/** The MCP gateway's AI clients: `mcp_<random>` (dynamic registration) or an https URL (Client ID Metadata Document). */
export const isMcpClientId = (clientId: string) => clientId.startsWith("mcp_") || /^https:\/\//.test(clientId);

/** Actor and via of a change made with a platform token (contract §2): user / service (API key) / app. */
export function auditActorFromPrincipal(p: Pick<BasePrincipal, "subject" | "subjectType" | "clientId">): { actor: AuditActor; via: AuditVia } {
  const via: AuditVia = isMcpClientId(p.clientId) ? "mcp" : "api";
  if (p.subjectType === "user") return { actor: { type: "user", sub: p.subject, clientId: p.clientId }, via };
  if (p.subjectType === "service") return { actor: { type: "service", clientId: p.clientId }, via };
  return { actor: { type: "app", clientId: p.clientId }, via };
}

/** Actor and via of a change a signed-in person made in the app's own panel. */
export function auditActorFromSession(session: { sub: string; label?: string }): { actor: AuditActor; via: AuditVia } {
  return { actor: { type: "user", sub: session.sub, ...(session.label ? { label: session.label } : {}) }, via: "panel" };
}

/** Actor and via of a change an automation rule made by itself. */
export function auditActorForAutomation(rule: { name: string; ownerSub?: string | null }): { actor: AuditActor; via: AuditVia } {
  return { actor: { type: "automation", label: rule.name, ...(rule.ownerSub ? { sub: rule.ownerSub } : {}) }, via: "automation" };
}

/** The app's own jobs (imports, clean-ups). */
export const auditSystemActor = (): { actor: AuditActor; via: null } => ({ actor: { type: "system" }, via: null });

/**
 * The entry the action pipeline records for a successful write / irreversible action. `summary` defaults to the
 * action's Polish title; `automation` overrides the actor when an automation runs the action in-process.
 */
export function auditEntryForAction(o: {
  action: string;
  subjectRef?: string | null;
  principal: Pick<BasePrincipal, "subject" | "subjectType" | "clientId">;
  title?: string;
  summary?: string;
  at?: Date;
  causationRoot?: string | null;
  automation?: { name: string; ownerSub?: string | null };
}): AuditEntryInput {
  const who = o.automation ? auditActorForAutomation(o.automation) : auditActorFromPrincipal(o.principal);
  return {
    action: o.action,
    subject: o.subjectRef ?? null,
    summary: o.summary ?? o.title ?? `Akcja ${o.action}`,
    ...who,
    causationRoot: o.causationRoot ?? null,
    ...(o.at ? { occurredAt: o.at } : {}),
  };
}

// ---------------------------------------------------------------------------
// Validation (the portal's `parseAuditEntry` rules)
// ---------------------------------------------------------------------------

/** One line of text: control characters and line breaks become spaces, runs of spaces collapse. */
export function oneLine(v: string): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const CLIENT_ID_RE = /^[\x21-\x7e]{1,300}$/;
const API_KEY_RE = /^key_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NormalisedEntry {
  occurredAt: Date;
  actor: AuditActor;
  action: string;
  subject: string | null;
  summary: string;
  via: AuditVia | null;
  causationRoot: string | null;
}

/** Normalises an entry, or returns the reason the portal would reject it. */
export function normaliseAuditEntry(app: string, e: AuditEntryInput, now: Date): { ok: true; entry: NormalisedEntry } | { ok: false; reason: string } {
  if (!ACTION_NAME_RE.test(e.action) || !e.action.startsWith(`${app}.`)) return { ok: false, reason: "action_not_owned" };
  if (e.subject) {
    const p = parseRef(e.subject);
    if (!p || p.app !== app || e.subject.length > 400) return { ok: false, reason: "invalid_subject" };
  }
  const summary = cut(oneLine(e.summary ?? ""), MAX_SUMMARY_LENGTH);
  if (!summary) return { ok: false, reason: "invalid_entry: empty summary" };
  if (e.via && !["panel", "api", "mcp", "automation"].includes(e.via)) return { ok: false, reason: "invalid_entry: via" };
  if (e.causationRoot && !UUID_RE.test(e.causationRoot)) return { ok: false, reason: "invalid_entry: causationRoot" };
  const a = e.actor;
  const actor: AuditActor = { type: a.type };
  if (a.sub) {
    if (!UUID_RE.test(a.sub)) return { ok: false, reason: "invalid_entry: actor.sub must be a portal sub (UUID)" };
    actor.sub = a.sub.toLowerCase();
  }
  if (a.clientId) {
    if (!CLIENT_ID_RE.test(a.clientId)) return { ok: false, reason: "invalid_entry: actor.clientId" };
    actor.clientId = a.clientId;
  }
  if (a.label) {
    const l = cut(oneLine(a.label), MAX_LABEL_LENGTH);
    if (l) actor.label = l;
  }
  if (a.type === "user" && !actor.sub) return { ok: false, reason: "invalid_entry: a user actor needs sub" };
  if (a.type === "service" && !(actor.clientId && API_KEY_RE.test(actor.clientId))) return { ok: false, reason: "invalid_entry: a service actor needs clientId key_<uuid>" };
  if (a.type === "app" && !actor.clientId) return { ok: false, reason: "invalid_entry: an app actor needs clientId" };
  if (a.type === "automation" && !actor.label) return { ok: false, reason: "invalid_entry: an automation actor needs label" };
  if (!["user", "service", "app", "automation", "system"].includes(a.type)) return { ok: false, reason: "invalid_entry: actor.type" };
  const occurredAt = e.occurredAt ?? now;
  if (Number.isNaN(occurredAt.getTime())) return { ok: false, reason: "invalid_time" };
  const entry: NormalisedEntry = {
    occurredAt,
    actor,
    action: e.action,
    subject: e.subject ?? null,
    summary,
    via: e.via ?? null,
    causationRoot: e.causationRoot ? e.causationRoot.toLowerCase() : null,
  };
  if (Buffer.byteLength(JSON.stringify(entry), "utf8") > MAX_AUDIT_ENTRY_BYTES - 200) return { ok: false, reason: "invalid_entry: too large" };
  return { ok: true, entry };
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

/**
 * The app's audit outbox. Columns other than the tenant column use these TS keys: id, seq, occurredAt, actor, action,
 * subject, summary, via, causationRoot, state, attempts, nextAttemptAt, lastError, rejectReason, settledAt, createdAt.
 */
export interface AuditOutboxSpec {
  table: KeyedTable;
  tenantKey: string;
}

const tenantUuid = (ref: () => PgColumn) => uuid().notNull().references(ref, { onDelete: "cascade" });
/** `{ [tenantKey]: uuid not null references tenant }` with the key as a literal type. */
function tenantColumn<K extends string>(key: K, ref: () => PgColumn) {
  return { [key]: tenantUuid(ref) } as { [P in K]: ReturnType<typeof tenantUuid> };
}

export function platformAuditOutboxTable<K extends string>(tenantKey: K, tenantRef: () => PgColumn, name = "platform_audit_outbox") {
  return pgTable(
    name,
    {
      /** The entry id – the portal's idempotency key. */
      id: uuid().primaryKey().defaultRandom(),
      seq: bigint({ mode: "number" }).generatedAlwaysAsIdentity().notNull(),
      ...tenantColumn(tenantKey, tenantRef),
      occurredAt: timestamp({ withTimezone: true }).notNull(),
      actor: jsonb().$type<AuditActor>().notNull(),
      action: text().notNull(),
      subject: text(),
      summary: text().notNull(),
      via: text().$type<AuditVia>(),
      causationRoot: uuid(),
      state: text().$type<"pending" | "sent" | "rejected">().notNull().default("pending"),
      attempts: integer().notNull().default(0),
      nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      lastError: text(),
      rejectReason: text(),
      settledAt: timestamp({ withTimezone: true }),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index(`${name}_pending_idx`)
        .on((t as unknown as Record<string, PgColumn>)[tenantKey]!, t.occurredAt, t.seq)
        .where(sql`${t.state} = 'pending'`),
      index(`${name}_settled_idx`).on(t.state, t.settledAt).where(sql`${t.state} <> 'pending'`),
      check(`${name}_state_check`, sql`${t.state} in ('pending', 'sent', 'rejected')`),
    ],
  );
}

export function platformAuditOutboxSql(opts: { tenantTable: string; tenantColumn: string; table?: string }): string {
  const n = opts.table ?? "platform_audit_outbox";
  const t = opts.tenantColumn;
  return `
create table if not exists ${n} (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity not null,
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  occurred_at timestamptz not null,
  actor jsonb not null,
  action text not null,
  subject text,
  summary text not null,
  via text,
  causation_root uuid,
  state text not null default 'pending' constraint ${n}_state_check check (state in ('pending', 'sent', 'rejected')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  reject_reason text,
  settled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists ${n}_pending_idx on ${n} (${t}, occurred_at, seq) where state = 'pending';
create index if not exists ${n}_settled_idx on ${n} (state, settled_at) where state <> 'pending';
`;
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

export interface AuditRecorderOptions {
  /** This app's key (actions and subjects must be its own). */
  app: string;
  maxPending?: number;
  now?: () => Date;
  log?: (msg: string, err?: unknown) => void;
  /** Throw instead of logging (tests). */
  strict?: boolean;
}

export function createAuditRecorder(spec: AuditOutboxSpec, opts: AuditRecorderOptions) {
  const t = spec.table;
  const c = (k: string) => column(t, k);
  const maxPending = opts.maxPending ?? DEFAULT_MAX_PENDING;
  const log = opts.log ?? ((msg: string, err?: unknown) => console.error(msg, err instanceof Error ? err.message : (err ?? "")));

  /** Writes the entry in `tx` (a savepoint); returns its id, or null when it was skipped (logged). Never throws. */
  async function record(tx: AnyPgDatabase, tenantId: string, input: AuditEntryInput): Promise<string | null> {
    try {
      const n = normaliseAuditEntry(opts.app, input, opts.now?.() ?? new Date());
      if (!n.ok) throw new Error(`entry ${input.action} skipped: ${n.reason}`);
      const e = n.entry;
      const run = async (db: AnyPgDatabase): Promise<string | null> => {
        const capped = db
          .select({ one: sql<number>`1`.as("one") })
          .from(t)
          .where(and(eq(c(spec.tenantKey), tenantId), eq(c("state"), "pending")))
          .limit(maxPending)
          .as("backlog");
        const [{ n: backlog } = { n: 0 }] = (await db.select({ n: sql<number>`count(*)::int` }).from(capped)) as Array<{ n: number }>;
        if ((backlog ?? 0) >= maxPending) {
          log(`[platform.audit] tenant=${tenantId} backlog of ${maxPending} unsent entries – ${e.action} dropped`);
          return null;
        }
        const [row] = (await db
          .insert(t)
          .values({
            [spec.tenantKey]: tenantId,
            occurredAt: e.occurredAt,
            nextAttemptAt: e.occurredAt,
            actor: e.actor,
            action: e.action,
            subject: e.subject,
            summary: e.summary,
            via: e.via,
            causationRoot: e.causationRoot,
          } as never)
          .returning({ id: c("id") })) as Array<{ id: string }>;
        return row!.id;
      };
      return isTransaction(tx) ? await tx.transaction((sp) => run(sp)) : await run(tx);
    } catch (err) {
      if (opts.strict) throw err;
      log(`[platform.audit] ${input.action} not recorded`, err);
      return null;
    }
  }

  return { record };
}

export type AuditRecorder = ReturnType<typeof createAuditRecorder>;

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface AuditSenderConfig {
  /** `{portal}/api/platform/v1/audit`. */
  endpoint: string;
  clientId: string;
  clientSecret: string;
}

export function auditSenderConfigFromEnv(env: Record<string, string | undefined> = process.env): AuditSenderConfig {
  return { endpoint: `${servicesUrlFromEnv(env)}${AUDIT_PATH}`, ...clientCredentialsFromEnv(env) };
}

export interface AuditSenderDeps {
  db: AnyPgDatabase;
  outbox: AuditOutboxSpec;
  tenants: TenantTableSpec;
  config: AuditSenderConfig;
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?: { warn(msg: string): void; error(msg: string): void; info?(msg: string): void };
}

interface OutboxRow {
  id: string;
  occurredAt: Date;
  actor: AuditActor;
  action: string;
  subject: string | null;
  summary: string;
  via: AuditVia | null;
  causationRoot: string | null;
  attempts: number;
  nextAttemptAt: Date;
}

/** Wire form of one entry (§17). */
export function toAuditWire(row: OutboxRow, organizationId: string) {
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    organizationId,
    actor: row.actor,
    action: row.action,
    ...(row.subject ? { subject: row.subject } : {}),
    summary: row.summary,
    ...(row.via ? { via: row.via } : {}),
    ...(row.causationRoot ? { causationRoot: row.causationRoot } : {}),
  };
}

const responseSchema = z.object({
  results: z.array(z.object({ id: z.string(), status: z.enum(["accepted", "duplicate", "rejected"]), reason: z.string().optional() })),
});

const BACKOFF_BASE_MS = 10_000;
const BACKOFF_MAX_MS = 60 * 60_000;
const RETRY_AFTER_MAX_MS = 24 * 60 * 60_000;
export const auditBackoffMs = (attempts: number) => Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);

export type AuditTenantOutcome =
  | { kind: "busy" | "empty" | "waiting" | "not_operational" }
  | { kind: "delivered"; sent: number; rejected: number; batch: number }
  | { kind: "failed"; error: string; batch: number; retryInMs: number };

export function createAuditSender(deps: AuditSenderDeps) {
  const o = deps.outbox.table;
  const key = deps.outbox.tenantKey;
  const oc = (k: string) => column(o, k);
  const tc = (k: string) => column(deps.tenants.table, k);
  const log = deps.log ?? console;

  async function post(body: string, now: Date) {
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(deps.timeoutMs ?? 15_000);
      res = await (deps.fetch ?? fetch)(deps.config.endpoint, {
        method: "POST",
        headers: { authorization: clientBasicAuth(deps.config.clientId, deps.config.clientSecret), "content-type": "application/json", accept: "application/json" },
        body,
        redirect: "error",
        signal: deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout,
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : "Error";
      return { ok: false as const, error: name === "TimeoutError" ? "timeout" : name === "AbortError" ? "aborted" : `network:${name}`, retryAfterMs: null };
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 400 || res.status === 401) log.error(`[platform.audit] the portal answered ${res.status} – check OIDC_CLIENT_ID / OIDC_CLIENT_SECRET / the entries`);
      const ra = res.headers.get("retry-after")?.trim();
      let retryAfterMs: number | null = null;
      if (ra && /^\d+$/.test(ra)) retryAfterMs = Math.min(Number(ra) * 1000, RETRY_AFTER_MAX_MS);
      else if (ra && !Number.isNaN(Date.parse(ra))) retryAfterMs = Math.min(Math.max(0, Date.parse(ra) - now.getTime()), RETRY_AFTER_MAX_MS);
      return { ok: false as const, error: `http_${res.status}`, retryAfterMs };
    }
    const parsed = responseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return { ok: false as const, error: "invalid_response", retryAfterMs: null };
    return { ok: true as const, results: parsed.data.results };
  }

  async function deliverTenant(tenantId: string): Promise<AuditTenantOutcome> {
    const now = deps.now?.() ?? new Date();
    return deps.db.transaction(async (tx) => {
      if (!(await tryAdvisoryXactLock(tx, `platform-audit:${tenantId}`))) return { kind: "busy" } as const;
      const [tenant] = (await tx
        .select({ organizationId: tc(deps.tenants.organizationIdKey) })
        .from(deps.tenants.table)
        .where(and(eq(tc(deps.tenants.idKey), tenantId), deps.tenants.operational()))
        .limit(1)) as Array<{ organizationId: string }>;
      if (!tenant) return { kind: "not_operational" } as const;

      // Too old for the portal's window: rejected locally, never sent.
      const cutoff = new Date(now.getTime() - (AUDIT_MAX_AGE_DAYS * 86_400_000 - 60_000));
      await tx
        .update(o)
        .set({ state: "rejected", settledAt: now, rejectReason: "invalid_time" } as never)
        .where(and(eq(oc(key), tenantId), eq(oc("state"), "pending"), lt(oc("occurredAt"), cutoff)));

      let rows = (await tx
        .select()
        .from(o)
        .where(and(eq(oc(key), tenantId), eq(oc("state"), "pending")))
        .orderBy(asc(oc("occurredAt")), asc(oc("seq")))
        .limit(MAX_AUDIT_BATCH)) as unknown as OutboxRow[];
      if (rows.length === 0) return { kind: "empty" } as const;
      if (rows[0]!.nextAttemptAt.getTime() > now.getTime()) return { kind: "waiting" } as const;
      let body = JSON.stringify({ entries: rows.map((r) => toAuditWire(r, tenant.organizationId)) });
      while (Buffer.byteLength(body) > MAX_AUDIT_BATCH_BYTES && rows.length > 1) {
        rows = rows.slice(0, Math.ceil(rows.length / 2));
        body = JSON.stringify({ entries: rows.map((r) => toAuditWire(r, tenant.organizationId)) });
      }
      const ids = rows.map((r) => r.id);
      const result = await post(body, now);
      const byId = result.ok ? new Map(result.results.map((r) => [r.id.toLowerCase(), r])) : null;
      if (!result.ok || ids.some((id) => !byId!.has(id.toLowerCase()))) {
        const error = result.ok ? "invalid_response" : result.error;
        const retryInMs = Math.max((!result.ok && result.retryAfterMs) || 0, auditBackoffMs(rows[0]!.attempts + 1));
        await tx
          .update(o)
          .set({ attempts: sql`${oc("attempts")} + 1`, nextAttemptAt: new Date(now.getTime() + retryInMs), lastError: error } as never)
          .where(inArray(oc("id"), ids));
        return { kind: "failed", error, batch: ids.length, retryInMs } as const;
      }
      const sent = ids.filter((id) => byId!.get(id.toLowerCase())!.status !== "rejected");
      if (sent.length) await tx.update(o).set({ state: "sent", settledAt: now, lastError: null } as never).where(inArray(oc("id"), sent));
      const rejected = ids.filter((id) => byId!.get(id.toLowerCase())!.status === "rejected");
      for (const id of rejected) {
        const reason = (byId!.get(id.toLowerCase())!.reason ?? "rejected").slice(0, 500);
        await tx.update(o).set({ state: "rejected", settledAt: now, rejectReason: reason } as never).where(eq(oc("id"), id));
        log.warn(`[platform.audit] tenant=${tenantId} entry=${id} rejected by the portal: ${reason}`);
      }
      return { kind: "delivered", sent: sent.length, rejected: rejected.length, batch: ids.length } as const;
    });
  }

  async function dueTenants(now: Date, limit = 50): Promise<string[]> {
    const rows = (await deps.db
      .selectDistinct({ tenantId: oc(key) })
      .from(o)
      .innerJoin(deps.tenants.table, eq(tc(deps.tenants.idKey), oc(key)))
      .where(and(eq(oc("state"), "pending"), sql`${oc("nextAttemptAt")} <= ${now.toISOString()}::timestamptz`, deps.tenants.operational()))
      .limit(limit)) as Array<{ tenantId: string }>;
    return rows.map((r) => r.tenantId);
  }

  async function sendDue() {
    const now = deps.now?.() ?? new Date();
    const summary = { tenants: 0, sent: 0, rejected: 0, failed: 0, more: false };
    for (const tenantId of await dueTenants(now)) {
      if (deps.signal?.aborted) break;
      try {
        const r = await deliverTenant(tenantId);
        summary.tenants++;
        if (r.kind === "delivered") {
          summary.sent += r.sent;
          summary.rejected += r.rejected;
          if (r.batch === MAX_AUDIT_BATCH) summary.more = true;
        } else if (r.kind === "failed") summary.failed += r.batch;
      } catch (e) {
        log.error(`[platform.audit] tenant=${tenantId} delivery failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return summary;
  }

  async function runLoop(opts: { signal: AbortSignal; intervalMs?: number }): Promise<void> {
    const interval = opts.intervalMs ?? 5_000;
    while (!opts.signal.aborted) {
      let more = false;
      try {
        more = (await sendDue()).more;
      } catch (e) {
        log.error(`[platform.audit] pass failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (more) continue;
      await new Promise<void>((resolve) => {
        if (opts.signal.aborted) return resolve();
        const timer = setTimeout(done, interval);
        function done() {
          clearTimeout(timer);
          opts.signal.removeEventListener("abort", done);
          resolve();
        }
        opts.signal.addEventListener("abort", done, { once: true });
      });
    }
  }

  async function cleanup(now: Date = deps.now?.() ?? new Date()) {
    const older = (days: number) => lt(oc("settledAt"), new Date(now.getTime() - days * 86_400_000));
    const sent = await deps.db.delete(o).where(and(eq(oc("state"), "sent"), older(AUDIT_SENT_RETENTION_DAYS))).returning({ id: oc("id") });
    const rejected = await deps.db.delete(o).where(and(eq(oc("state"), "rejected"), older(AUDIT_REJECTED_RETENTION_DAYS))).returning({ id: oc("id") });
    return { sent: sent.length, rejected: rejected.length };
  }

  return { deliverTenant, dueTenants, sendDue, runLoop, cleanup };
}

export type AuditSender = ReturnType<typeof createAuditSender>;
