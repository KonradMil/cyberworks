/**
 * Usage an app reports to the portal (contract §5a.3, integration guide §16): metrics only the app can see –
 * `{app}.api_requests`, `{app}.automation_runs`, `{app}.automation_steps` … – declared in the manifest
 * (`usageMetrics`) and reported as increments per company and UTC day.
 *
 *   const usage = createUsageCounter({ table: platformUsage, tenantKey: "tenantId" });
 *   await usage.count(tx, tenantId, "bookworks.api_requests");          // in the business transaction, never throws
 *   const reporter = createUsageReporter({ db, usage: spec, tenants, config: usageReporterConfigFromEnv() });
 *   await reporter.runLoop({ signal });                                   // worker; every few minutes
 *
 * Counting: one row per (tenant, metric, UTC day) with a running `count`; `count(...)` is an upsert in a SAVEPOINT of
 * the caller's transaction – an error (missing table, bad metric, lock timeout) is logged and swallowed, the business
 * change commits anyway. The count rolls back with the business change, so only committed work is counted.
 *
 * Reporting – exactly once (the portal counts a `reportId` once, remembers it ≥ 35 days, and answers `409
 * idempotency_conflict` for the same id with other content):
 * 1. FREEZE (own transaction, tenant lock): rows with `count > reported` and no pending report get
 *    `pending_count = min(count - reported, 10 000 000)` and ONE `pending_report_id` per tenant batch (≤ 100 rows);
 *    committed before anything is sent, so a crash or timeout re-sends identical content under the same id.
 * 2. SEND `POST {services}/usage { organizationId, reportId, entries: [{ metric, count: pending_count, occurredOn: day }] }`.
 * 3. SETTLE: `accepted` / `duplicate` → `reported += pending_count`, pending cleared. `409 idempotency_conflict` (the
 *    portal already holds this id) → settled too (never count twice), logged as an error. `422` (undeclared metric,
 *    date outside the window – an app bug) → the frozen amount is dropped (`dropped += pending_count`) and logged: it
 *    can never be accepted. `400`, `401`, `403`, `429` (+ Retry-After), `5xx`, transport → pending kept, backoff.
 * Days older than the portal's window (first day of the previous UTC month) are dropped unsent (logged); settled
 * rows are deleted after that window (`cleanup`). Increments counted while a report is in flight go into the next one.
 */
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { bigint, date, index, integer, pgTable, primaryKey, text, timestamp, uuid, type PgColumn } from "drizzle-orm/pg-core";
import { clientBasicAuth } from "../basic-auth";
import { clientCredentialsFromEnv, servicesUrlFromEnv } from "../config";
import { column, isTransaction, tryAdvisoryXactLock, type AnyPgDatabase, type KeyedTable, type TenantTableSpec } from "../db";

/** `{app}.{name}` or `{app}.{group}.{name}` – the portal's `APP_METRIC_RE`. */
export const APP_METRIC_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9](\.[a-z][a-z0-9_]{0,63}){1,2}$/;
export const USAGE_UNITS = ["count", "request", "run", "step", "message", "item"] as const;
export type UsageUnit = (typeof USAGE_UNITS)[number];
export const MAX_USAGE_ENTRIES = 100;
export const MAX_USAGE_COUNT = 10_000_000;
export const USAGE_PATH = "/usage";

/** Manifest `usageMetrics` item (§4 / guide §16.1). */
export interface UsageMetricDef {
  name: string;
  /** Polish, 1–120 characters. */
  title: string;
  unit?: UsageUnit;
}

/** Conventional metric names (the portal's default plan has limits for these). */
export const usageMetricNames = (app: string) => ({
  apiRequests: `${app}.api_requests`,
  automationRuns: `${app}.automation_runs`,
  automationSteps: `${app}.automation_steps`,
});

/** Validates manifest `usageMetrics` like the portal (which DROPS bad entries instead of failing). */
export function usageMetricProblems(app: string, metrics: readonly UsageMetricDef[]): string[] {
  const out: string[] = [];
  if (metrics.length > 50) out.push("at most 50 usageMetrics");
  for (const m of metrics) {
    if (!APP_METRIC_RE.test(m.name) || !m.name.startsWith(`${app}.`)) out.push(`${m.name}: must be ${app}.{name} or ${app}.{group}.{name}`);
    if (!m.title || m.title.trim().length < 1 || m.title.length > 120) out.push(`${m.name}: title must be 1–120 characters`);
    if (m.unit !== undefined && !USAGE_UNITS.includes(m.unit)) out.push(`${m.name}: unknown unit ${m.unit}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

/**
 * The app's counter table. Columns other than the tenant column use these TS keys: metric, day, count, reported,
 * dropped, pendingReportId, pendingCount, attempts, nextAttemptAt, lastError, updatedAt.
 */
export interface UsageTableSpec {
  table: KeyedTable;
  /** `tenantId` or `workspaceId`. */
  tenantKey: string;
}

const tenantUuid = (ref: () => PgColumn) => uuid().notNull().references(ref, { onDelete: "cascade" });
/** `{ [tenantKey]: uuid not null references tenant }` with the key as a literal type. */
function tenantColumn<K extends string>(key: K, ref: () => PgColumn) {
  return { [key]: tenantUuid(ref) } as { [P in K]: ReturnType<typeof tenantUuid> };
}

export function platformUsageTable<K extends string>(tenantKey: K, tenantRef: () => PgColumn, name = "platform_usage") {
  return pgTable(
    name,
    {
      ...tenantColumn(tenantKey, tenantRef),
      metric: text().notNull(),
      /** UTC calendar day. */
      day: date({ mode: "string" }).notNull(),
      count: bigint({ mode: "number" }).notNull().default(0),
      reported: bigint({ mode: "number" }).notNull().default(0),
      dropped: bigint({ mode: "number" }).notNull().default(0),
      pendingReportId: text(),
      pendingCount: bigint({ mode: "number" }),
      attempts: integer().notNull().default(0),
      nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      lastError: text(),
      updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ name: `${name}_pk`, columns: [(t as unknown as Record<string, PgColumn>)[tenantKey]!, t.metric, t.day] }),
      // The same partial index `platformUsageSql` creates (rows the reporter still has to send), so drizzle-kit
      // generates it and no app hand-edits its migration.
      index(`${name}_due_idx`)
        .on(t.nextAttemptAt)
        .where(sql`${t.count} > ${t.reported} + ${t.dropped} or ${t.pendingReportId} is not null`),
    ],
  );
}

/** DDL matching `platformUsageTable` (for a hand-written migration). */
export function platformUsageSql(opts: { tenantTable: string; tenantColumn: string; table?: string }): string {
  const n = opts.table ?? "platform_usage";
  const t = opts.tenantColumn;
  return `
create table if not exists ${n} (
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  metric text not null,
  day date not null,
  count bigint not null default 0,
  reported bigint not null default 0,
  dropped bigint not null default 0,
  pending_report_id text,
  pending_count bigint,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  updated_at timestamptz not null default now(),
  constraint ${n}_pk primary key (${t}, metric, day)
);
create index if not exists ${n}_due_idx on ${n} (next_attempt_at) where count > reported + dropped or pending_report_id is not null;
`;
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

export interface UsageCounterOptions {
  now?: () => Date;
  log?: (msg: string, err?: unknown) => void;
  /** Throw instead of swallowing (tests). */
  strict?: boolean;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export function createUsageCounter(spec: UsageTableSpec, opts: UsageCounterOptions = {}) {
  const t = spec.table;
  const c = (k: string) => column(t, k);
  const log = opts.log ?? ((msg: string, err?: unknown) => console.error(msg, err instanceof Error ? err.message : (err ?? "")));

  /**
   * Adds `n` (1–10 000 000, integer) to the tenant's metric of today (UTC) – inside `tx`, never throwing: a failure
   * is logged and the business transaction goes on. Returns whether it was counted.
   */
  async function count(tx: AnyPgDatabase, tenantId: string, metric: string, n = 1): Promise<boolean> {
    try {
      if (!APP_METRIC_RE.test(metric)) throw new Error(`invalid usage metric "${metric}"`);
      if (!Number.isInteger(n) || n < 1 || n > MAX_USAGE_COUNT) throw new Error(`usage count must be an integer 1–${MAX_USAGE_COUNT}`);
      const day = utcDay(opts.now?.() ?? new Date());
      const run = (db: AnyPgDatabase) =>
        db
          .insert(t)
          .values({ [spec.tenantKey]: tenantId, metric, day, count: n } as never)
          .onConflictDoUpdate({
            target: [c(spec.tenantKey), c("metric"), c("day")],
            set: { count: sql`${c("count")} + ${n}`, updatedAt: sql`now()` } as never,
          });
      // A savepoint inside a transaction, so a failure here cannot abort the caller's transaction.
      if (isTransaction(tx)) await tx.transaction(async (sp) => void (await run(sp)));
      else await run(tx);
      return true;
    } catch (e) {
      if (opts.strict) throw e;
      log(`[platform.usage] ${metric} not counted`, e);
      return false;
    }
  }

  return { count };
}

export type UsageCounter = ReturnType<typeof createUsageCounter>;


// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface UsageReporterConfig {
  /** `{portal}/api/platform/v1/usage`. */
  endpoint: string;
  clientId: string;
  clientSecret: string;
}

export function usageReporterConfigFromEnv(env: Record<string, string | undefined> = process.env): UsageReporterConfig {
  return { endpoint: `${servicesUrlFromEnv(env)}${USAGE_PATH}`, ...clientCredentialsFromEnv(env) };
}

/** One metric's state in the portal's answer (the app enforces its own limits from it). */
export interface UsageState {
  metric: string;
  month: string;
  count: number;
  limit: number | null;
  state: "ok" | "warning" | "exceeded" | "unlimited" | (string & {});
}

export interface UsageReporterDeps {
  db: AnyPgDatabase;
  usage: UsageTableSpec;
  tenants: TenantTableSpec;
  config: UsageReporterConfig;
  /** App key – prefix of report ids. */
  app: string;
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The portal's current-month totals after an accepted report (store them to enforce limits). */
  onUsage?(tenantId: string, usage: UsageState[]): void | Promise<void>;
  log?: { warn(msg: string): void; error(msg: string): void; info?(msg: string): void };
}

export type UsageTenantOutcome =
  | { kind: "busy" | "empty" | "waiting" | "not_operational" }
  | { kind: "reported"; status: "accepted" | "duplicate" | "conflict"; entries: number }
  | { kind: "dropped"; entries: number; error: string }
  | { kind: "failed"; error: string; entries: number; retryInMs: number };

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 6 * 60 * 60_000;
const RETRY_AFTER_MAX_MS = 24 * 60 * 60_000;

export const usageBackoffMs = (attempts: number) => Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);

/** First UTC day the portal still accepts (first day of the previous UTC month). */
export const usageWindowStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);

interface Row {
  metric: string;
  day: string;
  count: number;
  reported: number;
  dropped: number;
  pendingReportId: string | null;
  pendingCount: number | null;
  attempts: number;
  nextAttemptAt: Date;
}

export function createUsageReporter(deps: UsageReporterDeps) {
  const t = deps.usage.table;
  const key = deps.usage.tenantKey;
  const c = (k: string) => column(t, k);
  const tc = (k: string) => column(deps.tenants.table, k);
  const log = deps.log ?? console;
  const unreported = sql`${c("count")} > ${c("reported")} + ${c("dropped")}`;

  /** Step 1: freeze one batch of the tenant (or return the batch already in flight). */
  async function freeze(tenantId: string, now: Date): Promise<{ reportId: string; rows: Row[] } | { waiting: true } | null> {
    return deps.db.transaction(async (tx) => {
      if (!(await tryAdvisoryXactLock(tx, `platform-usage:${tenantId}`))) return { waiting: true as const };
      const windowStart = usageWindowStart(now);
      // Too old for the portal's window: drop unsent (logged once per row).
      const stale = (await tx
        .update(t)
        .set({ dropped: sql`${c("count")} - ${c("reported")}`, pendingReportId: null, pendingCount: null, lastError: "outside_window" } as never)
        .where(and(eq(c(key), tenantId), lt(c("day"), windowStart), or(sql`${unreported}`, sql`${c("pendingReportId")} is not null`)))
        .returning({ metric: c("metric"), day: c("day") })) as Array<{ metric: string; day: string }>;
      for (const s of stale) log.warn(`[platform.usage] tenant=${tenantId} ${s.metric} ${s.day} dropped: outside the portal's window`);

      const pending = (await tx
        .select()
        .from(t)
        .where(and(eq(c(key), tenantId), sql`${c("pendingReportId")} is not null`))
        .orderBy(c("day"), c("metric"))) as unknown as Row[];
      if (pending.length > 0) {
        if (pending[0]!.nextAttemptAt.getTime() > now.getTime()) return { waiting: true as const };
        return { reportId: pending[0]!.pendingReportId!, rows: pending.filter((r) => r.pendingReportId === pending[0]!.pendingReportId) };
      }
      const fresh = (await tx
        .select()
        .from(t)
        .where(and(eq(c(key), tenantId), unreported, isNull(c("pendingReportId"))))
        .orderBy(c("day"), c("metric"))
        .limit(MAX_USAGE_ENTRIES)) as unknown as Row[];
      if (fresh.length === 0) return null;
      if (fresh.every((r) => r.nextAttemptAt.getTime() > now.getTime())) return { waiting: true as const };
      // Stable for retries; ≤ 100 chars of [A-Za-z0-9._:-].
      const reportId = `${deps.app}:${now.toISOString().replace(/\.\d+Z$/, "Z")}:${crypto.randomUUID()}`.slice(0, 100);
      for (const r of fresh) {
        const n = Math.min(r.count - r.reported - r.dropped, MAX_USAGE_COUNT);
        await tx
          .update(t)
          .set({ pendingReportId: reportId, pendingCount: n } as never)
          .where(and(eq(c(key), tenantId), eq(c("metric"), r.metric), eq(c("day"), r.day)));
        r.pendingReportId = reportId;
        r.pendingCount = n;
      }
      return { reportId, rows: fresh };
    });
  }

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
      return { status: 0, json: null as unknown, error: name === "TimeoutError" ? "timeout" : name === "AbortError" ? "aborted" : `network:${name}`, retryAfterMs: null as number | null };
    }
    const json: unknown = await res.json().catch(() => null);
    const ra = res.headers.get("retry-after")?.trim();
    let retryAfterMs: number | null = null;
    if (ra && /^\d+$/.test(ra)) retryAfterMs = Math.min(Number(ra) * 1000, RETRY_AFTER_MAX_MS);
    else if (ra && !Number.isNaN(Date.parse(ra))) retryAfterMs = Math.min(Math.max(0, Date.parse(ra) - now.getTime()), RETRY_AFTER_MAX_MS);
    const code = json && typeof json === "object" && typeof (json as { error?: unknown }).error === "string" ? (json as { error: string }).error : "";
    return { status: res.status, json, error: `http_${res.status}${code ? `:${code}` : ""}`, retryAfterMs };
  }

  const whereReport = (tenantId: string, reportId: string) => and(eq(c(key), tenantId), eq(c("pendingReportId"), reportId));

  /** Reports (at most) one batch of one tenant. */
  async function reportTenant(tenantId: string): Promise<UsageTenantOutcome> {
    const now = deps.now?.() ?? new Date();
    const [tenant] = (await deps.db
      .select({ organizationId: tc(deps.tenants.organizationIdKey) })
      .from(deps.tenants.table)
      .where(and(eq(tc(deps.tenants.idKey), tenantId), deps.tenants.operational()))
      .limit(1)) as Array<{ organizationId: string }>;
    if (!tenant) return { kind: "not_operational" };
    const batch = await freeze(tenantId, now);
    if (!batch) return { kind: "empty" };
    if ("waiting" in batch) return { kind: "waiting" };
    const entries = batch.rows.map((r) => ({ metric: r.metric, count: r.pendingCount!, occurredOn: r.day }));
    const r = await post(JSON.stringify({ organizationId: tenant.organizationId, reportId: batch.reportId, entries }), now);
    const settle = () =>
      deps.db
        .update(t)
        .set({ reported: sql`${c("reported")} + ${c("pendingCount")}`, pendingReportId: null, pendingCount: null, attempts: 0, lastError: null } as never)
        .where(whereReport(tenantId, batch.reportId));

    if (r.status === 200) {
      const body = r.json as { status?: unknown; usage?: unknown } | null;
      const status = body?.status === "duplicate" ? "duplicate" : "accepted";
      await settle();
      if (deps.onUsage && Array.isArray(body?.usage)) {
        try {
          await deps.onUsage(tenantId, body.usage as UsageState[]);
        } catch (e) {
          log.warn(`[platform.usage] onUsage failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return { kind: "reported", status, entries: entries.length };
    }
    if (r.status === 409) {
      // The portal already holds this id: whatever it holds counted once – never send it again.
      await settle();
      log.error(`[platform.usage] tenant=${tenantId} report ${batch.reportId}: ${r.error} – settled without resending`);
      return { kind: "reported", status: "conflict", entries: entries.length };
    }
    if (r.status === 422) {
      await deps.db
        .update(t)
        .set({ dropped: sql`${c("dropped")} + ${c("pendingCount")}`, pendingReportId: null, pendingCount: null, attempts: 0, lastError: r.error.slice(0, 500) } as never)
        .where(whereReport(tenantId, batch.reportId));
      log.error(`[platform.usage] tenant=${tenantId} report refused (${r.error}) – check usageMetrics in the manifest; ${entries.length} entr(ies) dropped`);
      return { kind: "dropped", entries: entries.length, error: r.error };
    }
    if (r.status === 400 || r.status === 401) log.error(`[platform.usage] the portal answered ${r.status} – check OIDC_CLIENT_ID / OIDC_CLIENT_SECRET / the report`);
    const attempts = Math.max(...batch.rows.map((x) => x.attempts)) + 1;
    const retryInMs = Math.max(r.retryAfterMs ?? 0, usageBackoffMs(attempts));
    await deps.db
      .update(t)
      .set({ attempts, nextAttemptAt: new Date(now.getTime() + retryInMs), lastError: r.error.slice(0, 500) } as never)
      .where(whereReport(tenantId, batch.reportId));
    return { kind: "failed", error: r.error, entries: entries.length, retryInMs };
  }

  /** Tenants with something to report (operational only). */
  async function dueTenants(now: Date, limit = 50): Promise<string[]> {
    const rows = (await deps.db
      .selectDistinct({ tenantId: c(key) })
      .from(t)
      .innerJoin(deps.tenants.table, eq(tc(deps.tenants.idKey), c(key)))
      .where(and(or(unreported, sql`${c("pendingReportId")} is not null`), sql`${c("nextAttemptAt")} <= ${now.toISOString()}::timestamptz`, deps.tenants.operational()))
      .limit(limit)) as Array<{ tenantId: string }>;
    return rows.map((r) => r.tenantId);
  }

  /** One pass: every due tenant, one batch each (more batches follow on the next pass). */
  async function reportDue() {
    const now = deps.now?.() ?? new Date();
    const summary = { tenants: 0, reported: 0, failed: 0, dropped: 0 };
    for (const tenantId of await dueTenants(now)) {
      if (deps.signal?.aborted) break;
      try {
        const r = await reportTenant(tenantId);
        summary.tenants++;
        if (r.kind === "reported") summary.reported += r.entries;
        else if (r.kind === "failed") summary.failed += r.entries;
        else if (r.kind === "dropped") summary.dropped += r.entries;
      } catch (e) {
        log.error(`[platform.usage] tenant=${tenantId} report failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return summary;
  }

  /** The worker's loop: aggregate for `intervalMs` (default 5 minutes), then report; until `signal` aborts. */
  async function runLoop(opts: { signal: AbortSignal; intervalMs?: number }): Promise<void> {
    const interval = opts.intervalMs ?? 5 * 60_000;
    while (!opts.signal.aborted) {
      try {
        await reportDue();
      } catch (e) {
        log.error(`[platform.usage] pass failed: ${e instanceof Error ? e.message : String(e)}`);
      }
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

  /** Retention: settled rows of days before the portal's window. */
  async function cleanup(now: Date = deps.now?.() ?? new Date()): Promise<number> {
    const rows = await deps.db
      .delete(t)
      .where(and(lt(c("day"), usageWindowStart(now)), sql`not (${unreported})`, isNull(c("pendingReportId"))))
      .returning({ m: c("metric") });
    return rows.length;
  }

  return { reportTenant, reportDue, dueTenants, runLoop, cleanup };
}

export type UsageReporter = ReturnType<typeof createUsageReporter>;

