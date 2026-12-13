/**
 * Rule engine types. A rule is a pure, synchronous function over a window of recent data ({@link RuleContext});
 * everything it needs from the database (events, traffic, sources, settings, history lookups) is loaded up front by
 * `loadWindow` (window.ts). Findings are grouped into alerts by `(ruleId, groupKey)` in the alerts service.
 */
import type { ZodType } from "zod";
import type { events, sources, trafficMinutes, trafficTopIps } from "@/db/schema";
import type { Severity } from "@/server/ingest/contract";

/**
 * The event columns rules read (loadWindow selects only these). `attributes` holds only the keys some rule declares
 * in {@link RuleDef.attributeKeys} (others are not loaded).
 */
export type EventRow = Pick<
  typeof events.$inferSelect,
  | "sourceId"
  | "id"
  | "occurredAt"
  | "receivedAt"
  | "kind"
  | "severity"
  | "ip"
  | "country"
  | "actorSub"
  | "actorKey"
  | "actorName"
  | "actorRole"
  | "target"
  | "attributes"
>;
export type TrafficMinuteRow = typeof trafficMinutes.$inferSelect;
export type TrafficTopIpRow = typeof trafficTopIps.$inferSelect;
export type SourceRow = typeof sources.$inferSelect;

export interface EventRef {
  sourceId: string;
  eventId: string;
}

export interface Finding {
  /** Stable grouping key (see keys.ts); the alerts service groups and mutes by `(ruleId, groupKey)`. */
  groupKey: string;
  /** Polish, ≤ 80 chars (src/i18n/modules/rules.ts). */
  title: string;
  /** Polish, one plain sentence: what happened and why it is suspicious. */
  reason: string;
  severity: Severity;
  /** The events behind the finding, most recent first, at most {@link MAX_EVENT_REFS}. */
  eventRefs: EventRef[];
  /** How many events (or, for traffic rules, counted requests) matched – may exceed `eventRefs.length`. */
  eventCount: number;
  sourceIds: string[];
}

export const MAX_EVENT_REFS = 200;

/** Lookups over older data, precomputed by `loadWindow` so `evaluate` stays synchronous and pure. */
export interface HistoryReader {
  /**
   * True when `actorSub` logged in successfully before `at` (within the rule's look-back) but never from `country`:
   * the login at `at` is the first one from that country. False when the account has no earlier login at all
   * (no baseline to compare with) or was already seen in that country.
   */
  countryFirstSeen(actorSub: string, country: string, at: Date): boolean;
  /** Median `records` of the actor's `data.export` events in the look-back before the window; null if none. */
  exportMedian(actor: string): number | null;
}

export interface RuleSettingsValues {
  /** Tunnel server addresses (IPs or CIDRs). */
  tunnelIps: string[];
  /** Our own addresses (IPs or CIDRs) – never trigger ip-keyed rules. */
  allowedIps: string[];
}

export interface RuleContext<P> {
  now: Date;
  params: P;
  /** Events of the rule's `kinds` that arrived (`receivedAt`) in the rule's window, sorted by `occurredAt`. */
  events: EventRow[];
  /** Per-minute traffic rows in the rule's window (only for rules with `needs.traffic`). */
  traffic: TrafficMinuteRow[];
  /** Per-minute top-IP rows in the rule's window (only for rules with `needs.topIps`). */
  topIps: TrafficTopIpRow[];
  /** All sources (including disabled ones – rules decide). */
  sources: SourceRow[];
  settings: RuleSettingsValues;
  history: HistoryReader;
}

/** What `loadWindow` must fetch for a rule beyond its event kinds. */
export interface RuleNeeds {
  traffic?: boolean;
  topIps?: boolean;
  /** Look-back (days) for {@link HistoryReader.countryFirstSeen} over `auth.login.success`. */
  countryLookbackDays?: number;
  /** Look-back (days) for {@link HistoryReader.exportMedian} over `data.export`. */
  exportLookbackDays?: number;
}

export interface RuleDef<P> {
  id: string;
  /** Default severity (a rule may raise or lower it per finding, e.g. `admin-granted`). */
  severity: Severity;
  defaults: P;
  paramsSchema: ZodType<P>;
  /** Event kinds the rule reads (may be empty for traffic/source rules). */
  kinds: readonly string[];
  /**
   * Kind prefixes the rule reads besides {@link kinds} – every kind starting with one, e.g. `custom.serverworks.`
   * for a source's whole custom namespace. Loaded and capped per prefix like a kind (window.ts).
   */
  kindPrefixes?: readonly string[];
  /** `attributes` keys the rule reads; only these are loaded. */
  attributeKeys?: readonly string[];
  /** Minutes of events (by arrival time) and traffic the rule sees; at most 1440 plus a small load margin. */
  windowMinutes: (p: P) => number;
  needs?: (p: P) => RuleNeeds;
  evaluate(ctx: RuleContext<P>): Finding[];
}

/** A rule with its effective (defaults + stored overrides) params. */
export interface EffectiveRule<P = unknown> {
  def: RuleDef<P>;
  params: P;
}
