/**
 * `retention.run` (daily 03:30 Europe/Warsaw, queue policy `exclusive`): applies the retention policy.
 *
 * - Events (carry IP/account) older than 90 days are deleted. First, every alert that links such an event and has
 *   no summary yet gets `alerts.summary` written from its linked events still present, and its `alert_events`
 *   rows are deleted – the alert outlives its events as a summary.
 * - `traffic_top_ips` (carry IPs): 90 days.
 * - `traffic_minutes` (counts, no IP), closed alerts (by `last_seen_at`) and `rule_runs`: 13 calendar months.
 *   Open and acknowledged alerts are kept regardless of age.
 * - Expired operator sessions and remembered logout-token ids.
 *
 * Cutoffs are computed in SQL (`now - interval '90 days'` / `'13 months'`). Deletes run in batches so a large
 * backlog never holds long locks; a batch smaller than the limit ends the loop.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import { deleteExpiredAuthData } from "@/server/auth/service";

export const RETENTION_BATCH = 10_000;
/** Alerts summarised per round (each in its own short transaction). */
const SUMMARY_ROUND = 500;
const TOP_IPS = 10;

export interface AlertSummary {
  kinds: Record<string, number>;
  ips: { ip: string; count: number }[];
  /** ISO 8601 UTC; null only when none of the alert's events remained and the alert has no times (never in practice). */
  firstAt: string | null;
  lastAt: string | null;
}

export interface RetentionResult {
  summarisedAlerts: number;
  events: number;
  orphanLinks: number;
  trafficTopIps: number;
  trafficMinutes: number;
  closedAlerts: number;
  ruleRuns: number;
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

/** Writes the summary of one alert (only if it has none) from its linked events, then drops its links. */
async function summariseAlert(alertId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [alert] = await tx.execute<{ first_seen_at: string; last_seen_at: string }>(sql`
      select first_seen_at, last_seen_at from alerts where id = ${alertId} and summary is null for update`);
    if (!alert) return false;

    const linked = sql`
      select e.kind, host(e.ip) as ip, e.occurred_at from alert_events ae
      join events e on e.source_id = ae.source_id and e.id = ae.event_id
      where ae.alert_id = ${alertId}`;
    const kinds = await tx.execute<{ kind: string; count: number }>(
      sql`select kind, count(*)::int as count from (${linked}) l group by kind order by kind`,
    );
    const ips = await tx.execute<{ ip: string; count: number }>(sql`
      select ip, count(*)::int as count from (${linked}) l where ip is not null
      group by ip order by count desc, ip limit ${TOP_IPS}`);
    const [range] = await tx.execute<{ first_at: string | null; last_at: string | null }>(
      sql`select min(occurred_at) as first_at, max(occurred_at) as last_at from (${linked}) l`,
    );

    const summary: AlertSummary = {
      kinds: Object.fromEntries(kinds.map((r) => [r.kind, r.count])),
      ips: ips.map((r) => ({ ip: r.ip, count: r.count })),
      // None of the linked events left (all deleted earlier): fall back to the alert's own times.
      firstAt: iso(range?.first_at ?? alert.first_seen_at),
      lastAt: iso(range?.last_at ?? alert.last_seen_at),
    };
    await tx.execute(sql`update alerts set summary = ${JSON.stringify(summary)}::jsonb where id = ${alertId}`);
    await tx.execute(sql`delete from alert_events where alert_id = ${alertId}`);
    return true;
  });
}

export async function runRetention(options: RetentionOptions = {}): Promise<RetentionResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? RETENTION_BATCH;
  const at = sql`${now.toISOString()}::timestamptz`;
  const eventCutoff = sql`(${at} - interval '90 days')`;
  const longCutoff = sql`(${at} - interval '13 months')`;

  // 1. Summaries for alerts that link an event about to go (or already gone).
  let summarisedAlerts = 0;
  for (;;) {
    const candidates = await db.execute<{ id: string }>(sql`
      select a.id from alerts a
      where a.summary is null and exists (
        select 1 from alert_events ae
        left join events e on e.source_id = ae.source_id and e.id = ae.event_id
        where ae.alert_id = a.id and (e.id is null or e.occurred_at < ${eventCutoff}))
      limit ${SUMMARY_ROUND}`);
    for (const { id } of candidates) if (await summariseAlert(id)) summarisedAlerts++;
    if (candidates.length < SUMMARY_ROUND) break;
  }

  // 2. Events past 90 days.
  const events = await deleteInBatches(
    (n) => sql`
      delete from events where (source_id, id) in (
        select source_id, id from events where occurred_at < ${eventCutoff} limit ${n})`,
    batchSize,
  );

  // 3. Links of already-summarised alerts that now point at deleted events.
  const orphanLinks = await deleteInBatches(
    (n) => sql`
      delete from alert_events where (alert_id, source_id, event_id) in (
        select ae.alert_id, ae.source_id, ae.event_id from alert_events ae
        where not exists (select 1 from events e where e.source_id = ae.source_id and e.id = ae.event_id)
        limit ${n})`,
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

  const auth = await deleteExpiredAuthData(now);

  return {
    summarisedAlerts,
    events,
    orphanLinks,
    trafficTopIps,
    trafficMinutes,
    closedAlerts,
    ruleRuns,
    sessions: auth.sessions,
    logoutTokenIds: auth.logoutTokenIds,
  };
}
