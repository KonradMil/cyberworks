/**
 * Enqueueing runs, in the SAME transaction as the events (plug `enqueueRuns` into the event emitter's `afterInsert`):
 * a run exists exactly when its event exists.
 *
 * One run per enabled rule whose trigger lists the event's type (and, for rules bound to a parent, whose parent is the
 * event's – `parentOfEvent`; rules of a parent that no longer exists do not run – `liveParents`). Conditions are
 * evaluated by the runner. One rule lookup per event TYPE of a batch (bulk deletions emit thousands of events).
 *
 * Loop guard: an event of depth 8 writes `skipped` / `loop_guard` runs (the owner sees where the chain stopped).
 * Hourly limit per company (`runsPerHour`): runs above it are recorded as `skipped` / `rate_limited` – partially, the
 * runs that still fit run.
 */
import { and, arrayContains, count, eq, gte, inArray } from "drizzle-orm";
import type { AnyPgDatabase } from "../db";
import type { EmittedEvent, HostCore } from "./core";
import { eventRunCausation } from "./policy";

/** Whether `adding` more runs would take the company over the hourly limit (every run written counts). */
export async function overHourlyLimit(h: HostCore, db: AnyPgDatabase, tenantId: string, adding: number, now: Date): Promise<boolean> {
  return (await hourlyRoom(h, db, tenantId, now)) < adding;
}

async function hourlyRoom(h: HostCore, db: AnyPgDatabase, tenantId: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(h.runs.table)
    .where(and(h.runScope(tenantId), gte(h.uc("createdAt"), new Date(now.getTime() - 3600_000))));
  return Math.max(0, h.limits.runsPerHour - (row?.n ?? 0));
}

/** Writes the runs of `events` (one tenant, one transaction); returns how many were written (skipped ones included). */
export async function enqueueRuns(h: HostCore, tx: AnyPgDatabase, tenantId: string, events: readonly EmittedEvent[], opts: { now?: Date } = {}): Promise<number> {
  if (events.length === 0) return 0;
  const now = opts.now ?? h.now();
  const parentKey = h.rules.parentKey;
  const runs: Array<Record<string, unknown>> = [];
  const pending: number[] = [];

  for (const type of [...new Set(events.map((e) => e.type))]) {
    const ofType = events.filter((e) => e.type === type);
    let parents: string[] | null = null;
    if (parentKey && h.o.parentOfEvent) {
      parents = [...new Set(ofType.map((e) => h.o.parentOfEvent!(e)).filter((p): p is string => !!p))];
      if (h.o.liveParents && parents.length > 0) {
        const live = await h.o.liveParents(tx, tenantId, parents);
        parents = parents.filter((p) => live.has(p));
      }
      if (parents.length === 0) continue;
    }
    const rules = (await tx
      .select()
      .from(h.rules.table)
      .where(
        and(
          h.ruleScope(tenantId),
          eq(h.rc("enabled"), true),
          arrayContains(h.rc("triggerEvents"), [type]),
          parents && parentKey ? inArray(h.rc(parentKey), parents) : undefined,
        ),
      )).map(h.toRule);
    if (rules.length === 0) continue;
    for (const event of ofType) {
      const parent = parents ? h.o.parentOfEvent!(event) : null;
      const { causation, loop } = eventRunCausation(event);
      const snapshot = { id: event.id, type: event.type, occurredAt: event.occurredAt.toISOString(), subject: event.subject, fields: event.fields };
      for (const rule of rules) {
        if (parents && rule.parentId !== parent) continue;
        if (!loop) pending.push(runs.length);
        runs.push({
          [h.runs.tenantKey]: tenantId,
          ruleId: rule.id,
          ruleRevision: rule.revision,
          createdAt: now,
          event: snapshot,
          causation,
          ...(loop ? { state: "skipped", reason: "loop_guard", finishedAt: now, nextAttemptAt: now } : { state: "pending", nextAttemptAt: now }),
        });
      }
    }
  }
  if (runs.length === 0) return 0;

  if (pending.length > 0) {
    const room = await hourlyRoom(h, tx, tenantId, now);
    for (const i of pending.slice(room)) runs[i] = { ...runs[i]!, state: "skipped", reason: "rate_limited", finishedAt: now };
  }
  for (let i = 0; i < runs.length; i += 500) await tx.insert(h.runs.table).values(runs.slice(i, i + 500) as never);
  const skipped = runs.filter((r) => r.state === "skipped");
  if (skipped.length > 0) h.log.warn(`[automations] ${skipped.length} of ${runs.length} run(s) skipped: ${[...new Set(skipped.map((r) => String(r.reason)))].join(", ")}`);
  return runs.length;
}
