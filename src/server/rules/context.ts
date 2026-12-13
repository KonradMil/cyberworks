/**
 * Pure glue between the loaded window (window.ts) and one rule: cuts the shared data down to the rule's kinds and
 * window, so a rule only ever sees what it asked for.
 */
import type {
  EffectiveRule,
  EventRow,
  Finding,
  HistoryReader,
  RuleContext,
  RuleSettingsValues,
  SourceRow,
  TrafficMinuteRow,
  TrafficTopIpRow,
} from "./types";

/** Everything `loadWindow` fetched for one evaluation run (shared by all rules). */
export interface WindowData {
  now: Date;
  events: EventRow[];
  traffic: TrafficMinuteRow[];
  topIps: TrafficTopIpRow[];
  sources: SourceRow[];
  settings: RuleSettingsValues;
  history: HistoryReader;
  /**
   * Event kinds (and `<prefix>*` for kind prefixes) whose rows were capped at `MAX_ROWS_PER_KIND` this run (flood;
   * counts saturate).
   */
  truncated: string[];
}

const MINUTE_MS = 60_000;

/** Start of an event window: `now − minutes`, compared with `receivedAt` (arrival time, see window.ts). */
export function eventWindowStart(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * MINUTE_MS);
}

/**
 * First traffic minute of a window: the window holds `minutes` per-minute rows ending with the current (partial)
 * minute, e.g. 5 minutes at 12:03:30 → 11:59, 12:00, 12:01, 12:02, 12:03.
 */
export function trafficWindowStart(now: Date, minutes: number): Date {
  const current = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  return new Date(current - (minutes - 1) * MINUTE_MS);
}

export function contextFor<P>(rule: EffectiveRule<P>, data: WindowData): RuleContext<P> {
  const { def, params } = rule;
  const minutes = def.windowMinutes(params);
  const needs = def.needs?.(params) ?? {};
  const kinds = new Set(def.kinds);
  const prefixes = def.kindPrefixes ?? [];
  const wanted = (kind: string) => kinds.has(kind) || prefixes.some((p) => kind.startsWith(p));
  const eventsFrom = eventWindowStart(data.now, minutes).getTime();
  const trafficFrom = trafficWindowStart(data.now, minutes).getTime();
  return {
    now: data.now,
    params,
    events:
      kinds.size === 0 && prefixes.length === 0
        ? []
        : data.events
            .filter((e) => wanted(e.kind) && e.receivedAt.getTime() >= eventsFrom && e.receivedAt <= data.now)
            .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()),
    traffic: needs.traffic ? data.traffic.filter((r) => r.minute.getTime() >= trafficFrom) : [],
    topIps: needs.topIps ? data.topIps.filter((r) => r.minute.getTime() >= trafficFrom) : [],
    sources: data.sources,
    settings: data.settings,
    history: data.history,
  };
}

/** Runs one rule over the loaded window. */
export function evaluateRule<P>(rule: EffectiveRule<P>, data: WindowData): Finding[] {
  return rule.def.evaluate(contextFor(rule, data));
}
