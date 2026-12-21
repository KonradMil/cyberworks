/**
 * Firing schedule triggers (every runner pass; only for a host whose rules table has `nextFireAt` / `triggerKind`).
 *
 * Each enabled schedule rule stores its next planned instant (`next_fire_at`, UTC – computed in the company's zone on
 * save, on enable and after every firing). A pass takes due rules one by one, each in its own transaction: lock the
 * rule row (FOR UPDATE SKIP LOCKED, operational tenants only) → decide the firing → write its runs → advance
 * `next_fire_at` past now → commit. Exactly once per planned instant with any number of workers; every run carries a
 * unique key (`schedule:<planned instant>:<object id | ->`) as a second line of defence (needs `triggerKey`).
 *
 * Catch-up: only the LATEST missed instant may still run, and only within `CATCH_UP_HOURS`; older missed instants are
 * one skipped `schedule_missed` entry, a too-late one `schedule_late`. `forEach`: one run per selected object (at most
 * `objectsPerFiring`; the rest is a skipped `selection_capped` entry), none matching → a skipped `selection_empty`
 * entry. The hourly limit applies. A run's causation starts a NEW chain rooted at the run (`<run id>;1`).
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { latestDue, nextFireTime, scheduleScope, TRIGGER_LIMITS, type ScheduleTrigger } from "../../automations";
import { column, type AnyPgDatabase } from "../db";
import type { HostCore, HostTenant } from "./core";
import { overHourlyLimit } from "./enqueue";
import { CATCH_UP_HOURS, ownRunCausation, SCHEDULE_RUN } from "./policy";
import { toDefinition } from "./repository";
import type { RuleRow } from "./tables";

const CATCH_UP_MS = CATCH_UP_HOURS * 3600_000;

type RunInsert = Record<string, unknown> & { id: string; state?: string; reason?: string };

function newRun(h: HostCore, tenantId: string, rule: RuleRow, key: string, at: Date, subject: string, fields: Record<string, unknown>): RunInsert {
  const id = randomUUID();
  return {
    id,
    [h.runs.tenantKey]: tenantId,
    ruleId: rule.id,
    ruleRevision: rule.revision,
    ...(h.hasTriggerKey ? { triggerKey: key } : {}),
    event: { id, type: SCHEDULE_RUN, occurredAt: at.toISOString(), subject, fields },
    causation: ownRunCausation(id),
  };
}

const skipped = (run: RunInsert, reason: string, now: Date, error: string | null = null): RunInsert => ({ ...run, state: "skipped", reason, error, finishedAt: now, nextAttemptAt: now, createdAt: now });

/** Decides one due firing of `rule` and writes its runs; returns them (skipped entries included). */
export async function fireRule(h: HostCore, db: AnyPgDatabase, rule: RuleRow, tenant: HostTenant, now: Date): Promise<RunInsert[]> {
  const def = toDefinition(rule);
  const t = def.trigger;
  const setNext = (v: Record<string, unknown>) => db.update(h.rules.table).set(v as never).where(and(h.ruleScope(tenant.id), eq(h.rc("id"), rule.id)));
  if (t.kind !== "schedule" || !rule.nextFireAt) {
    await setNext({ nextFireAt: null });
    return [];
  }
  const tz = tenant.timeZone;
  const when = (d: Date) => h.formatDateTime(d, tz);
  const due = latestDue(t, rule.nextFireAt, now, tz);
  const planned = due.planned;
  const scope = scheduleScope(planned, tz);
  const key = (suffix: string) => `schedule:${planned.toISOString()}:${suffix}`;
  const runs: RunInsert[] = [];
  const L = h.texts.log;

  if (due.skipped > 0) {
    const first = rule.nextFireAt;
    runs.push(skipped(newRun(h, tenant.id, rule, `schedule:${first.toISOString()}:missed`, first, "", scheduleScope(first, tz)), "schedule_missed", now, L.missedDetail(due.skipped, when(first), when(due.lastSkipped ?? first))));
  }

  const firing: RunInsert[] = [];
  if (now.getTime() - planned.getTime() > CATCH_UP_MS) {
    runs.push(skipped(newRun(h, tenant.id, rule, key("late"), planned, "", scope), "schedule_late", now, L.lateDetail(when(planned), CATCH_UP_HOURS)));
  } else if (!t.forEach) {
    firing.push(newRun(h, tenant.id, rule, key("-"), planned, "", scope));
  } else if (!h.o.selectObjects) {
    runs.push(skipped(newRun(h, tenant.id, rule, key("empty"), planned, "", scope), "selection_empty", now));
  } else {
    const sel = await h.o.selectObjects({ db, tenant, ruleId: rule.id, selection: t.forEach, context: { today: String(scope.date), timeZone: tz } });
    const max = h.o.objectsPerFiring ?? TRIGGER_LIMITS.objectsPerFiring;
    for (const object of sel.objects.slice(0, max)) {
      firing.push({ ...newRun(h, tenant.id, rule, key(String(object.id)), planned, String(object.ref ?? ""), scope), snapshot: { object } });
    }
    const notes = [...(sel.objects.length > max ? [L.cappedDetail(sel.objects.length, max)] : []), ...(sel.scanCapped ? [L.scanCappedDetail(sel.scanned)] : [])];
    if (notes.length > 0) runs.push(skipped(newRun(h, tenant.id, rule, key("capped"), planned, "", scope), "selection_capped", now, notes.join(" ")));
    if (sel.objects.length === 0 && !sel.scanCapped) runs.push(skipped(newRun(h, tenant.id, rule, key("empty"), planned, "", scope), "selection_empty", now));
  }

  if (firing.length > 0) {
    const limited = await overHourlyLimit(h, db, tenant.id, firing.length + runs.length, now);
    for (const run of firing) runs.push(limited ? skipped(run, "rate_limited", now) : { ...run, state: "pending", nextAttemptAt: now, createdAt: now });
    if (limited) h.log.warn(`[automations] ${firing.length} scheduled run(s) of rule ${rule.id} skipped: rate_limited`);
  }

  if (runs.length > 0) await db.insert(h.runs.table).values(runs as never).onConflictDoNothing();
  const onlySkips = runs.length > 0 && runs.every((r) => r.state === "skipped");
  await setNext({ nextFireAt: nextFireTime(t, now, tz), ...(onlySkips ? { lastRunAt: now, lastRunState: "skipped" } : {}) });
  return runs;
}

/** One pass: fires up to `max` due schedule rules (each in its own transaction). Returns how many fired. */
export async function fireDueSchedules(h: HostCore, opts: { onlyTenantId?: string } = {}, max = 20): Promise<number> {
  if (!h.hasSchedule) return 0;
  const ten = h.o.tenants;
  const r = h.rc;
  let fired = 0;
  for (; fired < max; fired++) {
    const did = await h.db().transaction(async (tx) => {
      const now = h.now();
      const [due] = (await tx
        .select({ rule: h.rules.table, tenantId: column(ten.table, ten.idKey) })
        .from(h.rules.table)
        .innerJoin(ten.table, eq(column(ten.table, ten.idKey), r(h.rules.tenantKey)))
        .where(
          and(
            ten.operational(),
            opts.onlyTenantId ? eq(r(h.rules.tenantKey), opts.onlyTenantId) : undefined,
            eq(r("enabled"), true),
            isNotNull(r("nextFireAt")),
            lte(r("nextFireAt"), now),
          ),
        )
        .orderBy(asc(r("nextFireAt")))
        .limit(1)
        .for("update", { of: h.rules.table, skipLocked: true })) as Array<{ rule: unknown; tenantId: string }>;
      if (!due) return false;
      const rule = h.toRule(due.rule);
      const tenant = await h.tenant(tx, due.tenantId);
      try {
        await tx.transaction((sp) => fireRule(h, sp, rule, tenant!, now));
      } catch (e) {
        // A broken rule must not block the schedule: log it, plan its next firing, go on.
        h.log.error(`[automations] schedule of rule ${rule.id} failed: ${e instanceof Error ? e.message : String(e)}`);
        const t = toDefinition(rule).trigger;
        await tx
          .update(h.rules.table)
          .set({ nextFireAt: t.kind === "schedule" ? nextFireTime(t as ScheduleTrigger, now, tenant!.timeZone) : null } as never)
          .where(eq(r("id"), rule.id));
      }
      return true;
    });
    if (!did) break;
  }
  return fired;
}
