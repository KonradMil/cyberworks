/**
 * Loads everything one evaluation run needs, with a bounded number of queries and rows: one events query per kind
 * and per kind prefix (`RuleDef.kindPrefixes`, over the longest window any enabled rule wants for it), one per traffic
 * table, sources, settings, and one query per history look-up type. Rules then run synchronously over the result (context.ts → `evaluateRule`).
 *
 * Bounds (ruling R11): only the columns rules read are selected, `attributes` reduced to the keys rules declare
 * (`RuleDef.attributeKeys`); per kind at most {@link MAX_ROWS_PER_KIND} rows, the most recent by arrival – when a
 * flood exceeds it, the kind is listed in `WindowData.truncated` and logged, and counts saturate at the cap (still
 * far above every threshold); windows are at most 24 h (+ a small load margin).
 *
 * Arrival-time semantics (ruling R9): rule windows select events by `receivedAt`, not `occurredAt`. Sources and the
 * server agent buffer while offline, so an event that happened hours ago but arrived a minute ago is still evaluated
 * (e.g. an SSH login outside the tunnel). Thresholds count events that *arrived* in the window, so a buffered
 * burst flushed at once counts as arriving together. History look-ups (country baseline, export median) look back
 * by `occurredAt`; the export median excludes events that arrived in the window.
 */
import { and, desc, eq, gte, inArray, isNotNull, like, lt, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db/client";
import { events, settings, sources, trafficMinutes, trafficTopIps } from "@/db/schema";
import { MAX_EVENT_AGE_MS, MAX_EVENT_FUTURE_MS } from "@/server/ingest/contract";
import { eventWindowStart, trafficWindowStart, type WindowData } from "./context";
import { accountOf } from "./keys";
import type { AnyEffectiveRule } from "./registry";
import type { EventRow, HistoryReader, RuleSettingsValues } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Most rows of one event kind loaded per run (ruling R11). */
export const MAX_ROWS_PER_KIND = 20_000;
const ipListSchema = z.array(z.string());

/** Reads `tunnelIps` / `allowedIps`; a missing or malformed value counts as an empty list (and is logged). */
export async function loadRuleSettings(database: DbOrTx = db): Promise<RuleSettingsValues> {
  const rows = await database
    .select()
    .from(settings)
    .where(inArray(settings.key, ["tunnelIps", "allowedIps"]));
  const read = (key: keyof RuleSettingsValues): string[] => {
    const row = rows.find((r) => r.key === key);
    if (!row) return [];
    const parsed = ipListSchema.safeParse(row.value);
    if (!parsed.success) {
      console.warn(`[rules] setting ${key} is not a string array – treated as empty`);
      return [];
    }
    return parsed.data;
  };
  return { tunnelIps: read("tunnelIps"), allowedIps: read("allowedIps") };
}

/** `LIKE` pattern matching every kind that starts with `prefix` (`\`, `%` and `_` in it escaped). */
export function prefixPattern(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** `attributes` reduced to `keys` (absent keys dropped); `'{}'` when no rule reads attributes. */
function attributesSubset(keys: readonly string[]) {
  if (keys.length === 0) return sql<Record<string, unknown>>`'{}'::jsonb`.mapWith(events.attributes);
  const pairs = keys.map((k) => sql`${k}::text, ${events.attributes}->${k}::text`);
  return sql<Record<string, unknown>>`jsonb_strip_nulls(jsonb_build_object(${sql.join(pairs, sql`, `)}))`.mapWith(
    events.attributes,
  );
}

export interface LoadWindowOptions {
  database?: DbOrTx;
  /** Defaults to {@link MAX_ROWS_PER_KIND}; tests pass a small number. */
  maxRowsPerKind?: number;
}

export async function loadWindow(
  rules: readonly AnyEffectiveRule[],
  now: Date,
  { database = db, maxRowsPerKind = MAX_ROWS_PER_KIND }: LoadWindowOptions = {},
): Promise<WindowData> {
  // Upper bound for history look-ups by occurredAt (sources may run slightly ahead).
  const until = new Date(now.getTime() + MAX_EVENT_FUTURE_MS);

  // Events: longest window per kind, one capped query per kind.
  const kindMinutes = new Map<string, number>();
  const prefixMinutes = new Map<string, number>();
  const attributeKeys = new Set<string>();
  let trafficMinutesNeeded = 0;
  let topIpMinutesNeeded = 0;
  let countryLookbackDays = 0;
  let countryWindowMinutes = 0;
  let exportLookbackDays = 0;
  let exportWindowMinutes = 0;
  for (const { def, params } of rules) {
    const minutes = def.windowMinutes(params);
    for (const kind of def.kinds) kindMinutes.set(kind, Math.max(kindMinutes.get(kind) ?? 0, minutes));
    for (const prefix of def.kindPrefixes ?? []) prefixMinutes.set(prefix, Math.max(prefixMinutes.get(prefix) ?? 0, minutes));
    for (const key of def.attributeKeys ?? []) attributeKeys.add(key);
    const needs = def.needs?.(params) ?? {};
    if (needs.traffic) trafficMinutesNeeded = Math.max(trafficMinutesNeeded, minutes);
    if (needs.topIps) topIpMinutesNeeded = Math.max(topIpMinutesNeeded, minutes);
    if (needs.countryLookbackDays) {
      countryLookbackDays = Math.max(countryLookbackDays, needs.countryLookbackDays);
      countryWindowMinutes = Math.max(countryWindowMinutes, minutes);
    }
    if (needs.exportLookbackDays) {
      exportLookbackDays = Math.max(exportLookbackDays, needs.exportLookbackDays);
      exportWindowMinutes = Math.max(exportWindowMinutes, minutes);
    }
  }
  const columns = {
    sourceId: events.sourceId,
    id: events.id,
    occurredAt: events.occurredAt,
    receivedAt: events.receivedAt,
    kind: events.kind,
    severity: events.severity,
    ip: events.ip,
    country: events.country,
    actorSub: events.actorSub,
    actorKey: events.actorKey,
    actorName: events.actorName,
    actorRole: events.actorRole,
    target: events.target,
    attributes: attributesSubset([...attributeKeys].sort()),
  };
  const eventRows: EventRow[] = [];
  const truncated: string[] = [];
  // An event can match a kind and a prefix (or two prefixes): each is kept once.
  const loaded = new Set<string>();
  const loadEvents = async (label: string, match: SQL, minutes: number) => {
    const rows = await database
      .select(columns)
      .from(events)
      .where(and(match, gte(events.receivedAt, eventWindowStart(now, minutes)), lte(events.receivedAt, now)))
      .orderBy(desc(events.receivedAt))
      .limit(maxRowsPerKind + 1);
    if (rows.length > maxRowsPerKind) {
      rows.length = maxRowsPerKind;
      truncated.push(label);
      console.warn(`[rules] ${label}: more than ${maxRowsPerKind} events in ${minutes} min – evaluating the newest ${maxRowsPerKind}`);
    }
    for (const row of rows) {
      const key = `${row.sourceId}/${row.id}`;
      if (loaded.has(key)) continue;
      loaded.add(key);
      eventRows.push(row);
    }
  };
  for (const [kind, minutes] of kindMinutes) await loadEvents(kind, eq(events.kind, kind), minutes);
  for (const [prefix, minutes] of prefixMinutes) await loadEvents(`${prefix}*`, like(events.kind, prefixPattern(prefix)), minutes);

  const traffic =
    trafficMinutesNeeded > 0
      ? await database
          .select()
          .from(trafficMinutes)
          .where(and(gte(trafficMinutes.minute, trafficWindowStart(now, trafficMinutesNeeded)), lte(trafficMinutes.minute, now)))
      : [];
  const topIps =
    topIpMinutesNeeded > 0
      ? await database
          .select()
          .from(trafficTopIps)
          .where(and(gte(trafficTopIps.minute, trafficWindowStart(now, topIpMinutesNeeded)), lte(trafficTopIps.minute, now)))
      : [];

  const sourceRows = await database.select().from(sources);
  const ruleSettingsValues = await loadRuleSettings(database);

  const history: HistoryReader = {
    countryFirstSeen: await loadCountryHistory(database, eventRows, now, until, countryLookbackDays, countryWindowMinutes),
    exportMedian: await loadExportMedians(database, eventRows, now, exportLookbackDays, exportWindowMinutes),
  };

  return { now, events: eventRows, traffic, topIps, sources: sourceRows, settings: ruleSettingsValues, history, truncated };
}

/**
 * Earliest successful login per (account, country) since `now − lookback − window` for the accounts that logged in
 * within the window – one grouped query. A login is "first from a country" when the account has an earlier login
 * (from anywhere) but none from that country.
 */
async function loadCountryHistory(
  database: DbOrTx,
  windowEvents: readonly EventRow[],
  now: Date,
  until: Date,
  lookbackDays: number,
  windowMinutes: number,
): Promise<HistoryReader["countryFirstSeen"]> {
  if (lookbackDays === 0) return () => false;
  const subs = [
    ...new Set(windowEvents.filter((e) => e.kind === "auth.login.success" && e.actorSub && e.country).map((e) => e.actorSub!)),
  ];
  if (subs.length === 0) return () => false;
  // Window events may have occurred up to MAX_EVENT_AGE_MS before they arrived; look back from the oldest possible.
  const since = new Date(eventWindowStart(now, windowMinutes).getTime() - MAX_EVENT_AGE_MS - lookbackDays * DAY_MS);
  const country = sql<string>`upper(${events.country})`;
  const rows = await database
    .select({ actorSub: events.actorSub, country, first: sql<Date>`min(${events.occurredAt})`.mapWith(events.occurredAt) })
    .from(events)
    .where(
      and(
        eq(events.kind, "auth.login.success"),
        inArray(events.actorSub, subs),
        isNotNull(events.country),
        gte(events.occurredAt, since),
        lte(events.occurredAt, until),
      ),
    )
    .groupBy(events.actorSub, country);
  const firstSeen = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.actorSub) continue;
    const byCountry = firstSeen.get(row.actorSub) ?? new Map<string, number>();
    byCountry.set(row.country, row.first.getTime());
    firstSeen.set(row.actorSub, byCountry);
  }
  return (actorSub, countryCode, at) => {
    const byCountry = firstSeen.get(actorSub);
    if (!byCountry) return false;
    const atMs = at.getTime();
    const earliestAnywhere = Math.min(...byCountry.values());
    if (earliestAnywhere >= atMs) return false; // no earlier login at all: no baseline
    const earliestHere = byCountry.get(countryCode.toUpperCase());
    return earliestHere === undefined || earliestHere >= atMs;
  };
}

/**
 * Median exported `records` per account: exports that occurred in `[now − lookback, …]` and arrived before the
 * window (so the exports being judged are not part of their own baseline) – one grouped query.
 */
async function loadExportMedians(
  database: DbOrTx,
  windowEvents: readonly EventRow[],
  now: Date,
  lookbackDays: number,
  windowMinutes: number,
): Promise<HistoryReader["exportMedian"]> {
  if (lookbackDays === 0) return () => null;
  const actors = [
    ...new Set(windowEvents.filter((e) => e.kind === "data.export").map(accountOf).filter((a): a is string => a !== null)),
  ];
  if (actors.length === 0) return () => null;
  const actor = sql<string>`coalesce(${events.actorSub}, ${events.actorKey})`;
  const rows = await database
    .select({
      actor,
      median: sql<number>`percentile_cont(0.5) within group (order by (${events.attributes}->>'records')::numeric)`.mapWith(Number),
    })
    .from(events)
    .where(
      and(
        eq(events.kind, "data.export"),
        inArray(actor, actors),
        sql`jsonb_typeof(${events.attributes}->'records') = 'number'`,
        gte(events.occurredAt, new Date(now.getTime() - lookbackDays * DAY_MS)),
        lt(events.receivedAt, eventWindowStart(now, windowMinutes)),
      ),
    )
    .groupBy(actor);
  const medians = new Map(rows.map((r) => [r.actor, r.median]));
  return (a) => medians.get(a) ?? null;
}
