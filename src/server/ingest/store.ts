/**
 * Event store for ingest. Idempotent per (sourceId, id): a retried batch reports `duplicate` and writes nothing.
 * Accepted `http.summary` events also feed `traffic_minutes` / `traffic_top_ips` (duplicates do not, so retries
 * never double-count traffic).
 */
import { sql } from "drizzle-orm";
import { db, type Transaction } from "@/db/client";
import { events } from "@/db/schema";
import type { HttpSummaryAttributes, NormalisedEvent } from "./contract";
import { lookupGeo } from "./geo";

export type StoreStatus = "accepted" | "duplicate";
export type StoreResult = { id: string; status: StoreStatus };

const MINUTE_MS = 60_000;

/** Stores events in one transaction; results follow the input order. */
export async function storeEvents(
  sourceId: string,
  input: NormalisedEvent[],
  now: Date = new Date(),
): Promise<StoreResult[]> {
  if (input.length === 0) return [];
  return db.transaction(async (tx) => {
    // One statement: ON CONFLICT DO NOTHING also skips repeats of an id inside this very batch.
    const inserted = await tx
      .insert(events)
      .values(
        input.map((e) => {
          const geo = lookupGeo(e.ip);
          return {
            sourceId,
            id: e.id,
            occurredAt: e.occurredAt,
            receivedAt: now,
            kind: e.kind,
            severity: e.severity,
            ip: e.ip,
            country: geo.country,
            asn: geo.asn,
            userAgent: e.userAgent,
            actorSub: e.actorSub,
            actorKey: e.actorKey,
            actorName: e.actorName,
            actorRole: e.actorRole,
            target: e.target,
            attributes: e.attributes,
          };
        }),
      )
      .onConflictDoNothing({ target: [events.sourceId, events.id] })
      .returning({ id: events.id });

    // Each inserted id is claimed by its first occurrence; every other occurrence is a duplicate.
    const unclaimed = new Set(inserted.map((r) => r.id));
    const results: StoreResult[] = [];
    for (const e of input) {
      if (unclaimed.delete(e.id)) {
        results.push({ id: e.id, status: "accepted" });
        if (e.kind === "http.summary") await upsertTraffic(tx, sourceId, e.attributes as HttpSummaryAttributes);
      } else {
        results.push({ id: e.id, status: "duplicate" });
      }
    }
    return results;
  });
}

async function upsertTraffic(tx: Transaction, sourceId: string, s: HttpSummaryAttributes): Promise<void> {
  // Raw `sql` params: postgres.js only serialises Dates for typed columns, so send ISO text and cast.
  const minute = new Date(Math.floor(new Date(s.minute).getTime() / MINUTE_MS) * MINUTE_MS).toISOString();
  await tx.execute(sql`
    insert into traffic_minutes as t
      (source_id, minute, status2xx, status3xx, status4xx, status5xx, count401, count403, count404, count429, avg_ms, max_ms)
    values (${sourceId}::uuid, ${minute}::timestamptz, ${s.status["2xx"]}, ${s.status["3xx"]}, ${s.status["4xx"]}, ${s.status["5xx"]},
      ${s.counts["401"]}, ${s.counts["403"]}, ${s.counts["404"]}, ${s.counts["429"]}, ${s.avgMs}, ${s.maxMs})
    on conflict (source_id, minute) do update set
      status2xx = t.status2xx + excluded.status2xx,
      status3xx = t.status3xx + excluded.status3xx,
      status4xx = t.status4xx + excluded.status4xx,
      status5xx = t.status5xx + excluded.status5xx,
      count401 = t.count401 + excluded.count401,
      count403 = t.count403 + excluded.count403,
      count404 = t.count404 + excluded.count404,
      count429 = t.count429 + excluded.count429,
      avg_ms = coalesce(round(
        (t.avg_ms::numeric * (t.status2xx + t.status3xx + t.status4xx + t.status5xx)
          + excluded.avg_ms::numeric * (excluded.status2xx + excluded.status3xx + excluded.status4xx + excluded.status5xx))
        / nullif(t.status2xx + t.status3xx + t.status4xx + t.status5xx
          + excluded.status2xx + excluded.status3xx + excluded.status4xx + excluded.status5xx, 0)
      )::integer, greatest(t.avg_ms, excluded.avg_ms)),
      max_ms = greatest(t.max_ms, excluded.max_ms)
  `);

  // Merge repeated IPs first: one INSERT … ON CONFLICT DO UPDATE cannot touch the same row twice.
  const byIp = new Map<string, { requests: number; errors4xx: number }>();
  for (const entry of s.topIps) {
    const acc = byIp.get(entry.ip) ?? { requests: 0, errors4xx: 0 };
    acc.requests += entry.requests;
    acc.errors4xx += entry.errors4xx;
    byIp.set(entry.ip, acc);
  }
  if (byIp.size === 0) return;
  const rows = [...byIp].map(([ip, v]) => sql`(${sourceId}::uuid, ${minute}::timestamptz, ${ip}::inet, ${v.requests}, ${v.errors4xx})`);
  await tx.execute(sql`
    insert into traffic_top_ips as t (source_id, minute, ip, requests, errors4xx)
    values ${sql.join(rows, sql`, `)}
    on conflict (source_id, minute, ip) do update set
      requests = t.requests + excluded.requests,
      errors4xx = t.errors4xx + excluded.errors4xx
  `);
}
