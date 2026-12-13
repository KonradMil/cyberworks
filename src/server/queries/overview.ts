/** Read models of the overview (Przegląd): traffic of the last 24 h and the most active addresses. */
import { and, desc, gte, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { events, trafficMinutes, trafficTopIps } from "@/db/schema";
import { MAX_EVENT_FUTURE_MS } from "@/server/ingest/contract";

const HOUR_MS = 60 * 60 * 1000;
export const TRAFFIC_HOURS = 24;

export interface TrafficHour {
  /** Start of the hour (UTC instant). */
  hour: Date;
  /** 2xx + 3xx. */
  ok: number;
  client4xx: number;
  server5xx: number;
}

/** Start of the 24 hourly buckets ending with the current (partial) hour. */
export function trafficWindowStart(now: Date): Date {
  const currentHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  return new Date(currentHour - (TRAFFIC_HOURS - 1) * HOUR_MS);
}

/** Requests per hour over all sources, oldest first; exactly {@link TRAFFIC_HOURS} buckets (empty hours are 0). */
export async function trafficByHour(now: Date = new Date()): Promise<TrafficHour[]> {
  const start = trafficWindowStart(now);
  const end = new Date(start.getTime() + TRAFFIC_HOURS * HOUR_MS);
  const rows = await db
    .select({
      hour: sql<Date>`date_trunc('hour', ${trafficMinutes.minute})`.mapWith(trafficMinutes.minute),
      ok: sql<number>`sum(${trafficMinutes.status2xx} + ${trafficMinutes.status3xx})::float8`,
      client4xx: sql<number>`sum(${trafficMinutes.status4xx})::float8`,
      server5xx: sql<number>`sum(${trafficMinutes.status5xx})::float8`,
    })
    .from(trafficMinutes)
    .where(and(gte(trafficMinutes.minute, start), lt(trafficMinutes.minute, end)))
    .groupBy(sql`1`);
  const byHour = new Map(rows.map((r) => [r.hour.getTime(), r]));
  return Array.from({ length: TRAFFIC_HOURS }, (_, i) => {
    const hour = new Date(start.getTime() + i * HOUR_MS);
    const r = byHour.get(hour.getTime());
    return { hour, ok: Number(r?.ok ?? 0), client4xx: Number(r?.client4xx ?? 0), server5xx: Number(r?.server5xx ?? 0) };
  });
}

export interface ActiveIp {
  ip: string;
  /** HTTP requests counted in `traffic_top_ips` over 24 h. */
  requests: number;
  /** Of which 4xx. */
  errors4xx: number;
  /** Security events with this address over 24 h. */
  events: number;
}

/**
 * The most active addresses of the last 24 h: HTTP requests from the per-minute top lists plus security events
 * (SSH, logins, CrowdSec…), ranked by their sum.
 */
export async function topIps(now: Date = new Date(), limit = 5): Promise<ActiveIp[]> {
  const since = new Date(now.getTime() - TRAFFIC_HOURS * HOUR_MS);
  // Bounded on both sides: sources may report up to 5 min ahead (clock skew), never further.
  const until = new Date(now.getTime() + MAX_EVENT_FUTURE_MS);
  const traffic = await db
    .select({
      ip: trafficTopIps.ip,
      requests: sql<number>`sum(${trafficTopIps.requests})::float8`,
      errors4xx: sql<number>`sum(${trafficTopIps.errors4xx})::float8`,
    })
    .from(trafficTopIps)
    .where(and(gte(trafficTopIps.minute, since), lt(trafficTopIps.minute, until)))
    .groupBy(trafficTopIps.ip)
    .orderBy(desc(sql`2`))
    .limit(limit * 4);
  const fromEvents = await db
    .select({ ip: events.ip, count: sql<number>`count(*)::int` })
    .from(events)
    .where(and(gte(events.occurredAt, since), lt(events.occurredAt, until), isNotNull(events.ip)))
    .groupBy(events.ip)
    .orderBy(desc(sql`2`))
    .limit(limit * 4);
  const merged = new Map<string, ActiveIp>();
  for (const r of traffic) merged.set(r.ip, { ip: r.ip, requests: Number(r.requests), errors4xx: Number(r.errors4xx), events: 0 });
  for (const r of fromEvents) {
    if (!r.ip) continue;
    const entry = merged.get(r.ip) ?? { ip: r.ip, requests: 0, errors4xx: 0, events: 0 };
    entry.events = r.count;
    merged.set(r.ip, entry);
  }
  return [...merged.values()]
    .sort((a, b) => b.requests + b.events - (a.requests + a.events) || a.ip.localeCompare(b.ip))
    .slice(0, limit);
}
