/**
 * Outbox sender (contract §5.1): hands pending events to the portal, `POST {portal}/api/platform/v1/events` with the
 * app's OIDC client credentials (Basic, RFC 6749 §2.3.1). Runs in the app's worker (`runLoop`).
 *
 * - Per organization (= tenant), in `occurred_at` order (insert order `seq` breaks ties), batches of up to 100 and
 *   at most 1 MiB (halved until it fits).
 * - Answer `200`: `accepted` / `duplicate` → `sent`; `rejected` → kept as `rejected` with the reason, never retried.
 * - Anything else – `401`, `400` (both logged as operator errors), `429` / `503` (+ `Retry-After`), `5xx`, a
 *   malformed `200`, network error, timeout, shutdown – keeps the WHOLE batch pending with exponential backoff;
 *   nothing is dropped. The head of an organization's queue gates the organization, so a later event never
 *   overtakes an earlier one.
 * - Several worker instances: an organization is delivered by one sender at a time (transaction-scoped advisory lock
 *   held while its batch is read, posted and settled); a busy organization is skipped. A crash rolls back – the
 *   events stay pending and are re-sent (the portal answers `duplicate` for those it already has).
 * - One failing tenant never stops the pass for the others.
 * - Tenancy: events of a non-operational tenant are not sent; they wait (suspension is reversible) and are deleted
 *   with the company's data.
 * - Logs: tenant id, counts, status codes, reject reasons – never event fields.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { clientBasicAuth } from "../basic-auth";
import { column, tryAdvisoryXactLock, type AnyPgDatabase, type OutboxTableSpec, type TenantTableSpec } from "../db";

export const BATCH_SIZE = 100;
export const MAX_BATCH_BYTES = 1024 * 1024;
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_MAX_MS = 60 * 60_000;
const RETRY_AFTER_MAX_MS = 24 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const TENANTS_PER_PASS = 50;
export const SENT_RETENTION_DAYS = 7;
export const REJECTED_RETENTION_DAYS = 90;

export interface EventSenderConfig {
  endpoint: string;
  clientId: string;
  clientSecret: string;
}

export interface SenderDeps {
  db: AnyPgDatabase;
  outbox: OutboxTableSpec;
  tenants: TenantTableSpec;
  config: EventSenderConfig;
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** Worker shutdown: aborts a POST in flight (the batch stays pending). */
  signal?: AbortSignal;
  log?: { warn(msg: string): void; error(msg: string): void; info?(msg: string): void };
}

export interface OutboxRow {
  id: string;
  type: string;
  version: number;
  occurredAt: Date;
  subject: string;
  fields: Record<string, unknown>;
  causation: { root: string; depth: number } | null;
  attempts: number;
  nextAttemptAt: Date;
}

/** Wire envelope (§5 without `source` – the portal sets it). */
export function toEnvelope(row: OutboxRow, organizationId: string) {
  return {
    id: row.id,
    type: row.type,
    version: row.version,
    occurredAt: row.occurredAt.toISOString(),
    organizationId,
    subject: row.subject,
    ...(row.causation ? { causation: row.causation } : {}),
    data: { fields: row.fields },
  };
}

const responseSchema = z.object({
  results: z.array(z.object({ id: z.string(), status: z.enum(["accepted", "duplicate", "rejected"]), reason: z.string().optional() })),
});

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

/** `Retry-After`: delta seconds or an HTTP date; capped at 24 h. */
export function parseRetryAfter(value: string | null, now: Date): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v) * 1000, RETRY_AFTER_MAX_MS);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.min(Math.max(0, at - now.getTime()), RETRY_AFTER_MAX_MS);
}

export type TenantOutcome =
  | { kind: "busy" | "empty" | "waiting" | "not_operational" }
  | { kind: "delivered"; sent: number; rejected: number; batch: number }
  | { kind: "failed"; error: string; batch: number; retryInMs: number };

type PostResult =
  | { ok: true; results: z.infer<typeof responseSchema>["results"] }
  | { ok: false; error: string; retryAfterMs: number | null };

export interface PassSummary {
  tenants: number;
  sent: number;
  rejected: number;
  failed: number;
  /** Some tenant had a full batch delivered – more may be waiting. */
  more: boolean;
}

export function createOutboxSender(deps: SenderDeps) {
  const { outbox, tenants } = deps;
  const o = outbox.table;
  const oc = (k: string) => column(o, k);
  const tc = (k: string) => column(tenants.table, k);
  const log = deps.log ?? console;

  async function post(body: string, now: Date): Promise<PostResult> {
    const doFetch = deps.fetch ?? fetch;
    const { clientId, clientSecret, endpoint } = deps.config;
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      res = await doFetch(endpoint, {
        method: "POST",
        headers: { authorization: clientBasicAuth(clientId, clientSecret), "content-type": "application/json", accept: "application/json" },
        body,
        signal: deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout,
        redirect: "error",
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "Error";
      return { ok: false, error: name === "TimeoutError" ? "timeout" : name === "AbortError" ? "aborted" : `network:${name}`, retryAfterMs: null };
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 401 || res.status === 400) {
        log.error(`[platform-events] the portal answered ${res.status} – check OIDC_CLIENT_ID / OIDC_CLIENT_SECRET / PLATFORM_EVENTS_URL and the event envelope`);
      }
      return { ok: false, error: `http_${res.status}`, retryAfterMs: res.status === 429 || res.status === 503 ? parseRetryAfter(res.headers.get("retry-after"), now) : null };
    }
    const parsed = responseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return { ok: false, error: "invalid_response", retryAfterMs: null };
    return { ok: true, results: parsed.data.results };
  }

  /** Delivers (at most) one batch of one tenant. Safe to call concurrently from several processes. */
  async function deliverTenant(tenantId: string): Promise<TenantOutcome> {
    const now = deps.now?.() ?? new Date();
    return deps.db.transaction(async (tx) => {
      if (!(await tryAdvisoryXactLock(tx, `platform-outbox:${tenantId}`))) return { kind: "busy" } as const;

      const [tenant] = (await tx
        .select({ organizationId: tc(tenants.organizationIdKey) })
        .from(tenants.table)
        .where(and(eq(tc(tenants.idKey), tenantId), tenants.operational()))
        .limit(1)) as Array<{ organizationId: string }>;
      if (!tenant) return { kind: "not_operational" } as const;

      let rows = (await tx
        .select()
        .from(o)
        .where(and(eq(oc(outbox.tenantKey), tenantId), eq(oc("state"), "pending")))
        .orderBy(asc(oc("occurredAt")), asc(oc("seq")))
        .limit(BATCH_SIZE)) as unknown as OutboxRow[];
      if (rows.length === 0) return { kind: "empty" } as const;
      if (rows[0]!.nextAttemptAt.getTime() > now.getTime()) return { kind: "waiting" } as const;

      let body = JSON.stringify({ events: rows.map((r) => toEnvelope(r, tenant.organizationId)) });
      while (Buffer.byteLength(body) > MAX_BATCH_BYTES && rows.length > 1) {
        rows = rows.slice(0, Math.ceil(rows.length / 2));
        body = JSON.stringify({ events: rows.map((r) => toEnvelope(r, tenant.organizationId)) });
      }
      const ids = rows.map((r) => r.id);
      const result = await post(body, now);

      const byId = result.ok ? new Map(result.results.map((r) => [r.id, r])) : null;
      if (!result.ok || ids.some((id) => !byId!.has(id))) {
        const error = result.ok ? "invalid_response" : result.error;
        const attempts = rows[0]!.attempts + 1;
        const retryInMs = Math.max((!result.ok && result.retryAfterMs) || 0, backoffMs(attempts));
        await tx
          .update(o)
          .set({ attempts: sql`${oc("attempts")} + 1`, nextAttemptAt: new Date(now.getTime() + retryInMs), lastError: error } as never)
          .where(inArray(oc("id"), ids));
        return { kind: "failed", error, batch: ids.length, retryInMs } as const;
      }

      const sentIds = ids.filter((id) => byId!.get(id)!.status !== "rejected");
      if (sentIds.length > 0) {
        await tx.update(o).set({ state: "sent", settledAt: now, lastError: null } as never).where(inArray(oc("id"), sentIds));
      }
      const rejected = ids.filter((id) => byId!.get(id)!.status === "rejected");
      for (const id of rejected) {
        const reason = (byId!.get(id)!.reason ?? "rejected").slice(0, 500);
        await tx.update(o).set({ state: "rejected", settledAt: now, rejectReason: reason } as never).where(eq(oc("id"), id));
        log.warn(`[platform-events] tenant=${tenantId} event=${id} rejected by the portal: ${reason}`);
      }
      return { kind: "delivered", sent: sentIds.length, rejected: rejected.length, batch: ids.length } as const;
    });
  }

  /** Tenants whose queue head is due, operational tenants only, most overdue first. */
  async function dueTenants(now: Date, limit = TENANTS_PER_PASS): Promise<string[]> {
    const head = deps.db
      .selectDistinctOn([oc(outbox.tenantKey)], { tenantId: sql<string>`${oc(outbox.tenantKey)}`.as("tenant_id"), nextAttemptAt: sql<Date>`${oc("nextAttemptAt")}`.as("next_attempt_at") })
      .from(o)
      .where(eq(oc("state"), "pending"))
      .orderBy(oc(outbox.tenantKey), oc("occurredAt"), oc("seq"))
      .as("head");
    const rows = await deps.db
      .select({ tenantId: head.tenantId })
      .from(head)
      .innerJoin(tenants.table, eq(tc(tenants.idKey), head.tenantId))
      .where(and(sql`${head.nextAttemptAt} <= ${now.toISOString()}::timestamptz`, tenants.operational()))
      .orderBy(head.nextAttemptAt)
      .limit(limit);
    return rows.map((r) => r.tenantId as string);
  }

  /** One pass over every due tenant (one batch each). */
  async function sendDue(): Promise<PassSummary> {
    const now = deps.now?.() ?? new Date();
    const summary: PassSummary = { tenants: 0, sent: 0, rejected: 0, failed: 0, more: false };
    for (const tenantId of await dueTenants(now)) {
      if (deps.signal?.aborted) break;
      let r: TenantOutcome;
      try {
        r = await deliverTenant(tenantId);
      } catch (e) {
        log.error(`[platform-events] tenant=${tenantId} delivery failed: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      summary.tenants++;
      if (r.kind === "delivered") {
        summary.sent += r.sent;
        summary.rejected += r.rejected;
        if (r.batch === BATCH_SIZE) summary.more = true;
      } else if (r.kind === "failed") {
        summary.failed += r.batch;
        log.warn(`[platform-events] tenant=${tenantId} batch of ${r.batch} not delivered (${r.error}), retry in ${Math.round(r.retryInMs / 1000)} s`);
      }
    }
    return summary;
  }

  /** The worker's loop: a pass every `intervalMs` (at once again while full batches go out) until `signal` aborts. */
  async function runLoop(opts: { signal: AbortSignal; intervalMs?: number }): Promise<void> {
    const interval = opts.intervalMs ?? 2_000;
    while (!opts.signal.aborted) {
      let more = false;
      try {
        const s = await sendDue();
        more = s.more;
        if (s.sent || s.rejected || s.failed) {
          (log.info ?? console.log)(`[platform-events] pass: ${s.tenants} tenant(s), sent ${s.sent}, rejected ${s.rejected}, failed ${s.failed}`);
        }
      } catch (err) {
        log.error(`[platform-events] pass failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!more) await sleep(interval, opts.signal);
    }
  }

  /** Retention (daily job): sent rows after 7 days, rejected after 90; pending never. */
  async function cleanup(now: Date = deps.now?.() ?? new Date()) {
    const older = (days: number) => sql`${oc("settledAt")} < ${new Date(now.getTime() - days * 86_400_000).toISOString()}::timestamptz`;
    const sent = await deps.db.delete(o).where(and(eq(oc("state"), "sent"), older(SENT_RETENTION_DAYS))).returning({ id: oc("id") });
    const rejected = await deps.db.delete(o).where(and(eq(oc("state"), "rejected"), older(REJECTED_RETENTION_DAYS))).returning({ id: oc("id") });
    return { sent: sent.length, rejected: rejected.length };
  }

  return { deliverTenant, dueTenants, sendDue, runLoop, cleanup };
}

export type OutboxSender = ReturnType<typeof createOutboxSender>;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
