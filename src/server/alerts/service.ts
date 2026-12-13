/**
 * Grouped alerts (spec §9). Findings of a rule are folded into at most one non-closed alert per `(ruleId, groupKey)`
 * (partial unique index `alerts_open_rule_group_uq`); a closed alert is history, the next finding opens a new one.
 * Operator actions (acknowledge, close, mute) are recorded as `panel.setting.changed` events of WatchWorks' own
 * source.
 *
 * Counting (`alerts.eventCount`): rule windows overlap between runs, so a finding's `eventCount` is the count in the
 * *current* window and is never summed across runs. The alert's count is the number of distinct events ever linked
 * (existing count + refs linked for the first time, via `alert_events`' primary key), but at least the current
 * window count: `max(existing + newLinks, finding.eventCount)`. While every event fits into the 200 links this is
 * exact; past the cap (a flood) or for traffic findings without refs, it follows the largest window count seen –
 * a conservative lower bound that never double-counts.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, type Transaction } from "@/db/client";
import { alertEvents, alerts, mutes } from "@/db/schema";
import { SEVERITIES, type Severity } from "@/server/ingest/contract";
import { storeEvents } from "@/server/ingest/store";
import { MAX_EVENT_REFS, type Finding } from "@/server/rules/types";
import { ensureInternalSource } from "@/server/sources/service";

export type AlertId = string;
export type Alert = typeof alerts.$inferSelect;

/** Most events linked to one alert (`alert_events`). */
export const MAX_ALERT_EVENTS = MAX_EVENT_REFS;

/** Internal rule id of the rules job's own finding when `loadWindow` had to cap a kind (ruling R13). */
export const ENGINE_TRUNCATED_RULE_ID = "engine-truncated";

/** Order of {@link SEVERITIES}; an unknown or null value ranks below everything. */
export function severityRank(severity: string | null | undefined): number {
  return severity == null ? -1 : SEVERITIES.indexOf(severity as Severity);
}

function maxSeverity(a: Severity, b: Severity): Severity {
  return severityRank(a) >= severityRank(b) ? a : b;
}

export interface ApplyResult {
  /** Alerts opened by these findings. */
  opened: AlertId[];
  /**
   * Existing alerts whose severity rose in this call above the highest severity already notified
   * (`notifiedSeverity`, null = nothing sent yet). Only a rise counts: an alert that merely stays above
   * `notifiedSeverity` (its notification is still pending) is not reported again every run.
   */
  escalated: AlertId[];
  /**
   * `<groupKey>: <message>` per finding that could not be applied. A failing finding never stops the others, and the
   * alerts already committed are still reported in `opened` / `escalated` so their notifications go out.
   */
  errors: string[];
}

/**
 * Folds `findings` of `ruleId` into alerts at `now`. A finding whose `(ruleId, groupKey)` has an active mute
 * (`until` null or after `now`) is skipped. Each finding is applied in its own transaction.
 */
export async function applyFindings(ruleId: string, findings: readonly Finding[], now: Date): Promise<ApplyResult> {
  const result: ApplyResult = { opened: [], escalated: [], errors: [] };
  for (const finding of findings) {
    try {
      if (await isMuted(ruleId, finding.groupKey, now)) continue;
      const outcome = await db.transaction((tx) => applyOne(tx, ruleId, finding, now));
      if (outcome.opened) result.opened.push(outcome.id);
      else if (outcome.escalated) result.escalated.push(outcome.id);
    } catch (err) {
      console.error(`[alerts] ${ruleId}/${finding.groupKey} not applied:`, err);
      result.errors.push(`${finding.groupKey}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

async function isMuted(ruleId: string, groupKey: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: mutes.id })
    .from(mutes)
    .where(and(eq(mutes.ruleId, ruleId), eq(mutes.groupKey, groupKey), or(isNull(mutes.until), gt(mutes.until, now))))
    .limit(1);
  return row !== undefined;
}

async function findOpenForUpdate(tx: Transaction, ruleId: string, groupKey: string): Promise<Alert | undefined> {
  const [row] = await tx
    .select()
    .from(alerts)
    .where(and(eq(alerts.ruleId, ruleId), eq(alerts.groupKey, groupKey), ne(alerts.state, "closed")))
    .for("update");
  return row;
}

async function applyOne(
  tx: Transaction,
  ruleId: string,
  finding: Finding,
  now: Date,
): Promise<{ id: AlertId; opened: boolean; escalated: boolean }> {
  let existing = await findOpenForUpdate(tx, ruleId, finding.groupKey);
  if (!existing) {
    const [inserted] = await tx
      .insert(alerts)
      .values({
        ruleId,
        groupKey: finding.groupKey,
        severity: finding.severity,
        state: "open",
        title: finding.title,
        reason: finding.reason,
        firstSeenAt: now,
        lastSeenAt: now,
        eventCount: 0,
        sourceIds: [...new Set(finding.sourceIds)],
      })
      .onConflictDoNothing({ target: [alerts.ruleId, alerts.groupKey], where: sql`state <> 'closed'` })
      .returning();
    if (inserted) {
      const newLinks = await linkEvents(tx, inserted.id, finding, 0);
      await tx
        .update(alerts)
        .set({ eventCount: Math.max(newLinks, finding.eventCount) })
        .where(eq(alerts.id, inserted.id));
      return { id: inserted.id, opened: true, escalated: false };
    }
    // Lost a race with a concurrent insert: fold into that alert instead.
    existing = await findOpenForUpdate(tx, ruleId, finding.groupKey);
    if (!existing) throw new Error(`alert for ${ruleId}/${finding.groupKey} vanished during upsert`);
  }

  const [{ links } = { links: 0 }] = await tx
    .select({ links: sql<number>`count(*)::int` })
    .from(alertEvents)
    .where(eq(alertEvents.alertId, existing.id));
  const newLinks = await linkEvents(tx, existing.id, finding, links);
  const severity = maxSeverity(existing.severity, finding.severity);
  const rose = severityRank(severity) > severityRank(existing.severity);
  await tx
    .update(alerts)
    .set({
      severity,
      title: finding.title,
      reason: finding.reason,
      lastSeenAt: now,
      eventCount: Math.max(existing.eventCount + newLinks, finding.eventCount),
      sourceIds: [...new Set([...existing.sourceIds, ...finding.sourceIds])],
    })
    .where(eq(alerts.id, existing.id));
  return {
    id: existing.id,
    opened: false,
    escalated: rose && severityRank(severity) > severityRank(existing.notifiedSeverity),
  };
}

/**
 * Links the finding's refs not linked yet (newest first, until the alert has {@link MAX_ALERT_EVENTS}); returns how
 * many were linked for the first time.
 */
async function linkEvents(tx: Transaction, alertId: AlertId, finding: Finding, linked: number): Promise<number> {
  const room = MAX_ALERT_EVENTS - linked;
  if (room <= 0 || finding.eventRefs.length === 0) return 0;
  const refs = finding.eventRefs.slice(0, MAX_EVENT_REFS);
  const already = new Set(
    (
      await tx
        .select({ sourceId: alertEvents.sourceId, eventId: alertEvents.eventId })
        .from(alertEvents)
        .where(
          and(
            eq(alertEvents.alertId, alertId),
            inArray(
              alertEvents.eventId,
              refs.map((r) => r.eventId),
            ),
          ),
        )
    ).map((r) => `${r.sourceId}/${r.eventId}`),
  );
  const seen = new Set<string>();
  const fresh = refs.filter((r) => {
    const key = `${r.sourceId}/${r.eventId}`;
    if (already.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const toLink = fresh.slice(0, room);
  if (toLink.length === 0) return 0;
  const inserted = await tx
    .insert(alertEvents)
    .values(toLink.map((r) => ({ alertId, sourceId: r.sourceId, eventId: r.eventId })))
    .onConflictDoNothing()
    .returning({ eventId: alertEvents.eventId });
  return inserted.length;
}

/** Open → acknowledged. False when the alert does not exist or is not open. */
export async function acknowledge(id: AlertId, by: string, now: Date = new Date()): Promise<boolean> {
  const updated = await db
    .update(alerts)
    .set({ state: "acknowledged", acknowledgedBy: by })
    .where(and(eq(alerts.id, id), eq(alerts.state, "open")))
    .returning({ id: alerts.id });
  if (updated.length === 0) return false;
  await recordChange(by, { action: "alert.acknowledge", alertId: id }, now);
  return true;
}

/** Open or acknowledged → closed, with an optional note. False when the alert does not exist or is closed. */
export async function close(id: AlertId, by: string, note?: string, now: Date = new Date()): Promise<boolean> {
  const updated = await db
    .update(alerts)
    .set({ state: "closed", closedBy: by, ...(note !== undefined ? { note } : {}) })
    .where(and(eq(alerts.id, id), ne(alerts.state, "closed")))
    .returning({ id: alerts.id });
  if (updated.length === 0) return false;
  await recordChange(by, { action: "alert.close", alertId: id }, now);
  return true;
}

export interface MuteInput {
  ruleId: string;
  groupKey: string;
  /** Omitted / null = muted until removed. */
  until?: Date | null;
  reason: string;
  by: string;
}

/** Mutes `(ruleId, groupKey)`: later findings for it are skipped while the mute lasts. Returns the mute id. */
export async function mute(input: MuteInput, now: Date = new Date()): Promise<string> {
  const [row] = await db
    .insert(mutes)
    .values({
      ruleId: input.ruleId,
      groupKey: input.groupKey,
      until: input.until ?? null,
      reason: input.reason,
      createdBy: input.by,
      createdAt: now,
    })
    .returning({ id: mutes.id });
  await recordChange(input.by, { action: "mute.create", ruleId: input.ruleId, groupKey: input.groupKey }, now);
  return row!.id;
}

/**
 * Stores a `panel.setting.changed` event (actor = operator `sub`). Attributes hold only the action and ids – never
 * the operator's free-text note or reason. Recording never undoes the change; a failure is logged.
 */
async function recordChange(actorSub: string, attributes: Record<string, string>, now: Date): Promise<void> {
  try {
    const source = await ensureInternalSource();
    await storeEvents(
      source.id,
      [
        {
          id: randomUUID(),
          occurredAt: now,
          kind: "panel.setting.changed",
          severity: "info",
          ip: null,
          userAgent: null,
          actorSub,
          actorKey: null,
          actorRole: null,
          actorName: null,
          target: "panel",
          attributes,
        },
      ],
      now,
    );
  } catch (err) {
    console.error(`[alerts] could not record ${attributes.action}: ${(err as Error).message}`);
  }
}
