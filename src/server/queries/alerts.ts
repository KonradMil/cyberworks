/** Read models of alerts (Przegląd, Alarmy). */
import { and, desc, eq, gt, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import { alertEvents, alerts, events, mutes, operators, sources, type AlertState, type Severity } from "@/db/schema";
import type { AlertSummary } from "@/jobs/retention-job";
import { SEVERITIES } from "@/server/ingest/contract";
import { isUuid } from "./util";
import type { EventListRow } from "./events";

export type { AlertSummary };

export const ALERT_STATES = ["open", "acknowledged", "closed"] as const satisfies readonly AlertState[];
export const ALERTS_LIST_LIMIT = 200;

export type AlertRow = typeof alerts.$inferSelect;

/** Count of open (not acknowledged, not closed) alerts per severity; every severity present. */
export async function openAlertsBySeverity(): Promise<Record<Severity, number>> {
  const rows = await db
    .select({ severity: alerts.severity, count: sql<number>`count(*)::int` })
    .from(alerts)
    .where(eq(alerts.state, "open"))
    .groupBy(alerts.severity);
  const result = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>;
  for (const r of rows) result[r.severity] = r.count;
  return result;
}

export interface AlertFilters {
  /** Default: everything not closed. */
  state?: AlertState | "active" | "all";
  severity?: Severity;
}

/** Alerts most severe first, then most recent, at most {@link ALERTS_LIST_LIMIT}. */
export async function listAlerts(filters: AlertFilters = {}, limit = ALERTS_LIST_LIMIT): Promise<AlertRow[]> {
  const where: SQL[] = [];
  const state = filters.state ?? "active";
  if (state === "active") where.push(ne(alerts.state, "closed"));
  else if (state !== "all") where.push(eq(alerts.state, state));
  if (filters.severity) where.push(eq(alerts.severity, filters.severity));
  const severityOrder = sql`array_position(array['critical','warning','notice','info']::severity[], ${alerts.severity})`;
  return db
    .select()
    .from(alerts)
    .where(and(...where))
    .orderBy(severityOrder, desc(alerts.lastSeenAt))
    .limit(limit);
}

export interface ActiveMute {
  id: string;
  until: Date | null;
  reason: string;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
}

export interface AlertDetail {
  alert: AlertRow;
  /** Linked events still stored, newest first. */
  events: EventListRow[];
  /** How many links the alert has (some may have expired). */
  linkedCount: number;
  summary: AlertSummary | null;
  sourceNames: { id: string; name: string }[];
  /** Active mutes of the alert's (rule, key). */
  mutes: ActiveMute[];
  /** Operator `sub` → display name for the acknowledged/closed-by fields. */
  operatorNames: Record<string, string>;
}

function parseSummary(value: unknown): AlertSummary | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<AlertSummary>;
  return {
    kinds: v.kinds && typeof v.kinds === "object" ? v.kinds : {},
    ips: Array.isArray(v.ips) ? v.ips.filter((i) => i && typeof i.ip === "string" && typeof i.count === "number") : [],
    firstAt: typeof v.firstAt === "string" ? v.firstAt : null,
    lastAt: typeof v.lastAt === "string" ? v.lastAt : null,
  };
}

export async function getAlert(id: string, now: Date = new Date()): Promise<AlertDetail | null> {
  if (!isUuid(id)) return null;
  const [alert] = await db.select().from(alerts).where(eq(alerts.id, id));
  if (!alert) return null;
  const linked = await db
    .select({
      sourceId: events.sourceId,
      sourceName: sources.name,
      id: events.id,
      occurredAt: events.occurredAt,
      receivedAt: events.receivedAt,
      kind: events.kind,
      severity: events.severity,
      ip: events.ip,
      country: events.country,
      userAgent: events.userAgent,
      actorSub: events.actorSub,
      actorKey: events.actorKey,
      actorName: events.actorName,
      actorRole: events.actorRole,
      operatorName: operators.name,
      target: events.target,
      attributes: events.attributes,
    })
    .from(alertEvents)
    .innerJoin(events, and(eq(events.sourceId, alertEvents.sourceId), eq(events.id, alertEvents.eventId)))
    .innerJoin(sources, eq(sources.id, events.sourceId))
    .leftJoin(operators, eq(operators.subject, events.actorSub))
    .where(eq(alertEvents.alertId, id))
    .orderBy(desc(events.occurredAt), desc(events.id));
  const [{ count: linkedCount } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(alertEvents)
    .where(eq(alertEvents.alertId, id));
  const sourceRows =
    alert.sourceIds.length > 0
      ? await db.select({ id: sources.id, name: sources.name }).from(sources).where(inArray(sources.id, alert.sourceIds))
      : [];
  const muteRows = await db
    .select({
      id: mutes.id,
      until: mutes.until,
      reason: mutes.reason,
      createdBy: mutes.createdBy,
      createdByName: operators.name,
      createdAt: mutes.createdAt,
    })
    .from(mutes)
    .leftJoin(operators, eq(operators.subject, mutes.createdBy))
    .where(
      and(eq(mutes.ruleId, alert.ruleId), eq(mutes.groupKey, alert.groupKey), or(isNull(mutes.until), gt(mutes.until, now))),
    )
    .orderBy(desc(mutes.createdAt));
  const subjects = [alert.acknowledgedBy, alert.closedBy].filter((s): s is string => !!s);
  const names =
    subjects.length > 0
      ? await db.select({ subject: operators.subject, name: operators.name }).from(operators).where(inArray(operators.subject, subjects))
      : [];
  return {
    alert,
    events: linked,
    linkedCount,
    summary: parseSummary(alert.summary),
    sourceNames: sourceRows,
    mutes: muteRows,
    operatorNames: Object.fromEntries(names.map((n) => [n.subject, n.name])),
  };
}
