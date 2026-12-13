/**
 * `retention.run` (daily 03:30 Europe/Warsaw, queue policy `exclusive`): applies the retention policy.
 *
 * - Events (carry IP/account) older than 90 days are deleted. First, for every alert with links to such events (or
 *   to events already gone), exactly those links are folded into `alerts.summary` (accumulated across runs) and
 *   deleted; links to events still stored stay, so the alert detail keeps them (ruling R16).
 * - `traffic_top_ips` (carry IPs): 90 days.
 * - `traffic_minutes` (counts, no IP), closed alerts (by `last_seen_at`) and `rule_runs`: 13 calendar months.
 *   Open and acknowledged alerts are kept regardless of age.
 * - Mutes whose `until` passed more than 30 days ago (open-ended mutes stay until removed).
 * - Expired operator sessions and remembered logout-token ids.
 *
 * Cutoffs are computed in SQL (`now - interval '90 days'` / `'13 months'`). Deletes run in batches so a large
 * backlog never holds long locks; a batch smaller than the limit ends the loop.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import { deleteExpiredAuthData } from "@/server/auth/service";

export const RETENTION_BATCH = 10_000;
/** Alerts folded per round (each in its own short transaction). */
const SUMMARY_ROUND = 500;
const TOP_IPS = 10;

export interface AlertSummary {
  kinds: Record<string, number>;
  /** Top {@link TOP_IPS} by count; counts are kept so later folds merge correctly. */
  ips: { ip: string; count: number }[];
  /** ISO 8601 UTC, min / max `occurredAt` of the folded events; null while nothing was folded. */
  firstAt: string | null;
  lastAt: string | null;
}

const EMPTY_SUMMARY: AlertSummary = { kinds: {}, ips: [], firstAt: null, lastAt: null };

/** Adds `delta` to `base`: kinds summed, ips summed then cut to the top 10, firstAt = min, lastAt = max. */
export function mergeSummaries(base: AlertSummary, delta: AlertSummary): AlertSummary {
  const kinds = { ...base.kinds };
  for (const [kind, count] of Object.entries(delta.kinds)) kinds[kind] = (kinds[kind] ?? 0) + count;
  const ips = new Map(base.ips.map((r) => [r.ip, r.count]));
  for (const r of delta.ips) ips.set(r.ip, (ips.get(r.ip) ?? 0) + r.count);
  const pick = (a: string | null, b: string | null, fn: (x: number, y: number) => number) =>
    a === null ? b : b === null ? a : new Date(fn(Date.parse(a), Date.parse(b))).toISOString();
  return {
    kinds,
    ips: [...ips]
      .map(([ip, count]) => ({ ip, count }))
      .sort((x, y) => y.count - x.count || (x.ip < y.ip ? -1 : x.ip > y.ip ? 1 : 0))
      .slice(0, TOP_IPS),
    firstAt: pick(base.firstAt, delta.firstAt, Math.min),
    lastAt: pick(base.lastAt, delta.lastAt, Math.max),
  };
}

export interface RetentionResult {
  summarisedAlerts: number;
  /** Links folded into summaries or pointing at already-deleted events, removed. */
  foldedLinks: number;
  events: number;
  trafficTopIps: number;
  trafficMinutes: number;
  closedAlerts: number;
  ruleRuns: number;
  mutes: number;
  sessions: number;
  logoutTokenIds: number;
}

export interface RetentionOptions {
  now?: Date;
  /** Rows per delete statement (tests use a small one to exercise the loop). */
  batchSize?: number;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** Repeats a `delete … where key in (select key … limit n)` until a batch deletes fewer than `n` rows. */
async function deleteInBatches(statement: (limit: number) => SQL, batchSize: number): Promise<number> {
  let total = 0;
  for (;;) {
    const result = await db.execute(statement(batchSize));
    total += result.count;
    if (result.count < batchSize) return total;
  }
}

/**
 * Folds the alert's links to events past `cutoff` (or already gone) into its summary and deletes exactly those
 * links, under the alert row lock. Missing events contribute nothing; only their links are removed.
 */
async function foldAlertLinks(alertId: string, cutoff: SQL): Promise<{ folded: number; links: number } | null> {
  return db.transaction(async (tx) => {
    const [alert] = await tx.execute<{ summary: AlertSummary | null }>(sql`
      select summary from alerts where id = ${alertId} for update`);
    if (!alert) return null;

    const stale = sql`
      select e.kind, host(e.ip) as ip, e.occurred_at from alert_events ae
      join events e on e.source_id = ae.source_id and e.id = ae.event_id
      where ae.alert_id = ${alertId} and e.occurred_at < ${cutoff}`;
    const kinds = await tx.execute<{ kind: string; count: number }>(
      sql`select kind, count(*)::int as count from (${stale}) l group by kind`,
    );
    // All IPs of this fold (not only the top 10), so the merge with the stored counts ranks correctly.
    const ips = await tx.execute<{ ip: string; count: number }>(
      sql`select ip, count(*)::int as count from (${stale}) l where ip is not null group by ip`,
    );
    const [range] = await tx.execute<{ first_at: Date | string | null; last_at: Date | string | null }>(
      sql`select min(occurred_at) as first_at, max(occurred_at) as last_at from (${stale}) l`,
    );
    const folded = kinds.reduce((n, r) => n + r.count, 0);

    if (folded > 0) {
      const summary = mergeSummaries(alert.summary ?? EMPTY_SUMMARY, {
        kinds: Object.fromEntries(kinds.map((r) => [r.kind, r.count])),
        ips: ips.map((r) => ({ ip: r.ip, count: r.count })),
        firstAt: iso(range?.first_at ?? null),
        lastAt: iso(range?.last_at ?? null),
      });
      await tx.execute(sql`update alerts set summary = ${JSON.stringify(summary)}::jsonb where id = ${alertId}`);
    }
    const deleted = await tx.execute(sql`
      delete from alert_events ae where ae.alert_id = ${alertId} and not exists (
        select 1 from events e
        where e.source_id = ae.source_id and e.id = ae.event_id and e.occurred_at >= ${cutoff})`);
    return { folded, links: deleted.count };
  });
}

export async function runRetention(options: RetentionOptions = {}): Promise<RetentionResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? RETENTION_BATCH;
  const at = sql`${now.toISOString()}::timestamptz`;
  const eventCutoff = sql`(${at} - interval '90 days')`;
  const longCutoff = sql`(${at} - interval '13 months')`;

  // 1. Fold links to events about to go (or already gone) into their alerts' summaries.
  let summarisedAlerts = 0;
  let foldedLinks = 0;
  for (;;) {
    const candidates = await db.execute<{ id: string }>(sql`
      select distinct ae.alert_id as id from alert_events ae
      left join events e on e.source_id = ae.source_id and e.id = ae.event_id
      where e.id is null or e.occurred_at < ${eventCutoff}
      limit ${SUMMARY_ROUND}`);
    for (const { id } of candidates) {
      const result = await foldAlertLinks(id, eventCutoff);
      if (!result) continue;
      if (result.folded > 0) summarisedAlerts++;
      foldedLinks += result.links;
    }
    if (candidates.length < SUMMARY_ROUND) break;
  }

  // 2. Events past 90 days.
  const events = await deleteInBatches(
    (n) => sql`
      delete from events where (source_id, id) in (
        select source_id, id from events where occurred_at < ${eventCutoff} limit ${n})`,
    batchSize,
  );

  const trafficTopIps = await deleteInBatches(
    (n) => sql`
      delete from traffic_top_ips where (source_id, minute, ip) in (
        select source_id, minute, ip from traffic_top_ips where minute < ${eventCutoff} limit ${n})`,
    batchSize,
  );

  const trafficMinutes = await deleteInBatches(
    (n) => sql`
      delete from traffic_minutes where (source_id, minute) in (
        select source_id, minute from traffic_minutes where minute < ${longCutoff} limit ${n})`,
    batchSize,
  );

  // Cascades to alert_events and alert_deliveries.
  const closedAlerts = await deleteInBatches(
    (n) => sql`
      delete from alerts where id in (
        select id from alerts where state = 'closed' and last_seen_at < ${longCutoff} limit ${n})`,
    batchSize,
  );

  const ruleRuns = await deleteInBatches(
    (n) => sql`
      delete from rule_runs where id in (
        select id from rule_runs where started_at < ${longCutoff} order by id limit ${n})`,
    batchSize,
  );

  const mutes = await deleteInBatches(
    (n) => sql`
      delete from mutes where id in (
        select id from mutes where until is not null and until < (${at} - interval '30 days') limit ${n})`,
    batchSize,
  );

  const auth = await deleteExpiredAuthData(now);

  return {
    summarisedAlerts,
    foldedLinks,
    events,
    trafficTopIps,
    trafficMinutes,
    closedAlerts,
    ruleRuns,
    mutes,
    sessions: auth.sessions,
    logoutTokenIds: auth.logoutTokenIds,
  };
}
