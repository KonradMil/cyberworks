/**
 * Event list (Zdarzenia): filters by source, kind, IP, account and time range; keyset pagination ordered by
 * `occurredAt` desc, then `sourceId` desc, then `id` desc – (sourceId, id) is the primary key, so the order is total
 * and a cursor never skips or repeats a row, even while new events arrive. `occurredAt` (not arrival time) because
 * that is when it happened, which is what an operator looks for; `events_occurred_at_idx` and the per-filter
 * `(…, occurred_at)` indexes serve it. All writes come from JS dates (millisecond precision), so the cursor's ISO
 * time compares exactly.
 */
import { and, desc, eq, gte, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import { events, operators, sources, type Severity } from "@/db/schema";
import { normaliseIp } from "@/server/ingest/ip";
import { isUuid } from "./util";

export const EVENTS_PAGE_SIZE = 50;

export interface EventFilters {
  sourceId?: string;
  kind?: string;
  /** Any form `normaliseIp` accepts; compared in normalised form. */
  ip?: string;
  /** `actor.sub` or `actor.key`. */
  actor?: string;
  /** Inclusive lower bound of `occurredAt`. */
  from?: Date;
  /** Exclusive upper bound of `occurredAt`. */
  to?: Date;
}

export interface EventCursor {
  occurredAt: Date;
  sourceId: string;
  id: string;
}

export interface EventListRow {
  sourceId: string;
  sourceName: string;
  id: string;
  occurredAt: Date;
  receivedAt: Date;
  kind: string;
  severity: Severity;
  ip: string | null;
  country: string | null;
  userAgent: string | null;
  actorSub: string | null;
  actorKey: string | null;
  actorName: string | null;
  actorRole: string | null;
  /** The operator's name when `actorSub` is one of CyberWorks' operators (portal subjects are shared across apps). */
  operatorName: string | null;
  target: string | null;
  attributes: Record<string, unknown>;
}

export interface EventPage {
  rows: EventListRow[];
  /** Cursor of the next (older) page; null on the last page. */
  next: string | null;
  /** A filter value that can never match (e.g. a malformed IP) – the page is empty because of it. */
  invalid: (keyof EventFilters)[];
}

export function encodeCursor(c: EventCursor): string {
  return Buffer.from(`${c.occurredAt.toISOString()}|${c.sourceId}|${c.id}`, "utf8").toString("base64url");
}

/** Null for anything that is not a cursor this module produced. */
export function decodeCursor(raw: string | null | undefined): EventCursor | null {
  if (!raw || raw.length > 200) return null;
  const parts = Buffer.from(raw, "base64url").toString("utf8").split("|");
  if (parts.length !== 3) return null;
  const [iso, sourceId, id] = parts as [string, string, string];
  const occurredAt = new Date(iso);
  if (Number.isNaN(occurredAt.getTime()) || !isUuid(sourceId) || !isUuid(id)) return null;
  return { occurredAt, sourceId, id };
}

export async function listEvents(filters: EventFilters, cursor: string | null = null, limit = EVENTS_PAGE_SIZE): Promise<EventPage> {
  const where: SQL[] = [];
  const invalid: (keyof EventFilters)[] = [];
  if (filters.sourceId) {
    if (isUuid(filters.sourceId)) where.push(eq(events.sourceId, filters.sourceId));
    else invalid.push("sourceId");
  }
  if (filters.kind) where.push(eq(events.kind, filters.kind));
  if (filters.ip) {
    const ip = normaliseIp(filters.ip.trim());
    if (ip) where.push(sql`${events.ip} = ${ip}::inet`);
    else invalid.push("ip");
  }
  if (filters.actor) where.push(or(eq(events.actorSub, filters.actor), eq(events.actorKey, filters.actor))!);
  if (filters.from) where.push(gte(events.occurredAt, filters.from));
  if (filters.to) where.push(lt(events.occurredAt, filters.to));
  if (invalid.length > 0) return { rows: [], next: null, invalid };

  const after = decodeCursor(cursor);
  if (after) {
    where.push(
      sql`(${events.occurredAt}, ${events.sourceId}, ${events.id}) < (${after.occurredAt.toISOString()}::timestamptz, ${after.sourceId}::uuid, ${after.id}::uuid)`,
    );
  }

  const rows = await db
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
    .from(events)
    .innerJoin(sources, eq(sources.id, events.sourceId))
    .leftJoin(operators, eq(operators.subject, events.actorSub))
    .where(and(...where))
    .orderBy(desc(events.occurredAt), desc(events.sourceId), desc(events.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page,
    next: rows.length > limit && last ? encodeCursor(last) : null,
    invalid,
  };
}
