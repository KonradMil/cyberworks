/**
 * Grouped alerts (spec §9). Findings of a rule are folded into at most one non-closed alert per `(ruleId, groupKey)`
 * (partial unique index `alerts_open_rule_group_uq`). A closed alert is history: the next finding opens a new one, but
 * only for what the closed alert did not cover (see {@link sinceClose}) – closing an alert must not bring it straight
 * back from the same events and notify again.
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
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, type Transaction } from "@/db/client";
import { alertEvents, alerts, events, mutes, sources } from "@/db/schema";
import { SEVERITIES, type Severity } from "@/server/ingest/contract";
import { recordPanelChange as recordChange } from "@/server/panel/audit";
import { MAX_EVENT_REFS, type Finding } from "@/server/rules/types";

export type AlertId = string;
export type Alert = typeof alerts.$inferSelect;

/** Most events linked to one alert (`alert_events`). */
export const MAX_ALERT_EVENTS = MAX_EVENT_REFS;

/** Internal rule id of the rules job's own finding when `loadWindow` had to cap a kind (ruling R13). */
export const ENGINE_TRUNCATED_RULE_ID = "engine-truncated";

/** Id of the `source-silent` rule (src/server/rules/defs/source-silent.ts), whose findings never carry events. */
export const SOURCE_SILENT_RULE_ID = "source-silent";

export interface ApplyOptions {
  /**
   * The rule's window. A finding without event refs (traffic counts, engine-truncated) for a key whose alert was
   * closed less than this long ago is skipped. Default 0 (never skipped).
   */
  windowMinutes?: number;
}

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
 * (`until` null or after `now`) is skipped, and so is one that only repeats what a closed alert covered
 * ({@link sinceClose}). Each finding is applied in its own transaction.
 */
export async function applyFindings(
  ruleId: string,
  findings: readonly Finding[],
  now: Date,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const result: ApplyResult = { opened: [], escalated: [], errors: [] };
  for (const finding of findings) {
    try {
      if (await isMuted(ruleId, finding.groupKey, now)) continue;
      const outcome = await db.transaction((tx) => applyOne(tx, ruleId, finding, now, options));
      if (outcome === null) continue;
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

/**
 * What of `finding` is new since the newest closed alert of its `(ruleId, groupKey)`; null = nothing, skip it.
 * - With event refs: refs linked to the closed alert or received (`receivedAt`) at or before its `closedAt` are
 *   dropped; the rest (if any) open the new alert, counted by themselves.
 * - `source-silent`: skipped while the source has not reported (`lastSeenAt`) since the close.
 * - Other findings without refs (traffic counts, engine-truncated): skipped while the close is younger than the
 *   rule's window ({@link ApplyOptions.windowMinutes}).
 */
async function sinceClose(
  tx: Transaction,
  ruleId: string,
  finding: Finding,
  now: Date,
  options: ApplyOptions,
): Promise<Finding | null> {
  const [closed] = await tx
    .select({ id: alerts.id, closedAt: alerts.closedAt, lastSeenAt: alerts.lastSeenAt })
    .from(alerts)
    .where(and(eq(alerts.ruleId, ruleId), eq(alerts.groupKey, finding.groupKey), eq(alerts.state, "closed")))
    .orderBy(sql`${alerts.closedAt} desc nulls last`)
    .limit(1);
  if (!closed) return finding;
  const closedAt = closed.closedAt ?? closed.lastSeenAt;

  if (finding.eventRefs.length === 0) {
    if (ruleId === SOURCE_SILENT_RULE_ID) {
      if (finding.sourceIds.length === 0) return finding;
      const rows = await tx
        .select({ lastSeenAt: sources.lastSeenAt })
        .from(sources)
        .where(inArray(sources.id, finding.sourceIds));
      return rows.some((r) => r.lastSeenAt !== null && r.lastSeenAt > closedAt) ? finding : null;
    }
    const windowMs = (options.windowMinutes ?? 0) * 60_000;
    return closedAt.getTime() > now.getTime() - windowMs ? null : finding;
  }

  const refs = finding.eventRefs.slice(0, MAX_EVENT_REFS);
  const ids = refs.map((r) => r.eventId);
  const key = (sourceId: string, eventId: string) => `${sourceId}/${eventId}`;
  const linked = new Set(
    (
      await tx
        .select({ sourceId: alertEvents.sourceId, eventId: alertEvents.eventId })
        .from(alertEvents)
        .where(and(eq(alertEvents.alertId, closed.id), inArray(alertEvents.eventId, ids)))
    ).map((r) => key(r.sourceId, r.eventId)),
  );
  const before = new Set(
    (
      await tx
        .select({ sourceId: events.sourceId, id: events.id, receivedAt: events.receivedAt })
        .from(events)
        .where(and(inArray(events.sourceId, [...new Set(refs.map((r) => r.sourceId))]), inArray(events.id, ids)))
    )
      .filter((e) => e.receivedAt <= closedAt)
      .map((e) => key(e.sourceId, e.id)),
  );
  const fresh = refs.filter((r) => !linked.has(key(r.sourceId, r.eventId)) && !before.has(key(r.sourceId, r.eventId)));
  if (fresh.length === 0) return null;
  if (fresh.length === finding.eventRefs.length) return finding;
  return { ...finding, eventRefs: fresh, eventCount: fresh.length };
}

async function applyOne(
  tx: Transaction,
  ruleId: string,
  original: Finding,
  now: Date,
  options: ApplyOptions,
): Promise<{ id: AlertId; opened: boolean; escalated: boolean } | null> {
  let finding = original;
  let existing = await findOpenForUpdate(tx, ruleId, finding.groupKey);
  if (!existing) {
    const fresh = await sinceClose(tx, ruleId, finding, now, options);
    if (fresh === null) return null;
    finding = fresh;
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
        notifyPendingSince: now,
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
    // Lost a race with a concurrent insert: fold the whole finding into that alert instead.
    finding = original;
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
  // A rise from a severity already notified starts a new wait; one while a notification is pending keeps it.
  const wasNotified = severityRank(existing.severity) <= severityRank(existing.notifiedSeverity);
  await tx
    .update(alerts)
    .set({
      ...(rose && wasNotified ? { notifyPendingSince: now } : {}),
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
    .set({ state: "closed", closedBy: by, closedAt: now, ...(note !== undefined ? { note } : {}) })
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
