/** Test fixtures for pure rule tests (no DB). */
import { randomUUID } from "node:crypto";
import { contextFor, type WindowData } from "../context";
import type { EventRow, Finding, HistoryReader, RuleDef, SourceRow, TrafficMinuteRow, TrafficTopIpRow } from "../types";

export const NOW = new Date("2027-01-15T12:00:30Z");
export const SOURCE_A = "00000000-0000-4000-8000-00000000000a";
export const SOURCE_B = "00000000-0000-4000-8000-00000000000b";

/** `secondsAgo` before {@link NOW}. */
export function ago(secondsAgo: number, now = NOW): Date {
  return new Date(now.getTime() - secondsAgo * 1000);
}

/** An event; `receivedAt` defaults to its `occurredAt` (arrived without delay). */
export function ev(overrides: Partial<EventRow> = {}): EventRow {
  const occurredAt = overrides.occurredAt ?? ago(30);
  return {
    sourceId: SOURCE_A,
    id: randomUUID(),
    occurredAt,
    receivedAt: occurredAt,
    kind: "auth.login.failure",
    severity: "info",
    ip: "203.0.113.7",
    country: null,
    actorSub: null,
    actorKey: null,
    actorName: null,
    actorRole: null,
    target: null,
    attributes: {},
    ...overrides,
  };
}

/** `n` copies of an event, each a second apart (newest first at `startSecondsAgo`). */
export function evs(n: number, overrides: Partial<EventRow> = {}, startSecondsAgo = 10): EventRow[] {
  return Array.from({ length: n }, (_, i) => ev({ occurredAt: ago(startSecondsAgo + i), ...overrides }));
}

export function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: SOURCE_A,
    name: "portal",
    kind: "app",
    environment: "production",
    expectedIntervalSeconds: 60,
    trapPaths: null,
    lastSeenAt: NOW,
    agentVersion: null,
    droppedTotal: 0,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    disabledAt: null,
    ...overrides,
  };
}

export function minuteRow(overrides: Partial<TrafficMinuteRow> = {}): TrafficMinuteRow {
  return {
    sourceId: SOURCE_A,
    minute: new Date("2027-01-15T12:00:00Z"),
    status2xx: 0,
    status3xx: 0,
    status4xx: 0,
    status5xx: 0,
    count401: 0,
    count403: 0,
    count404: 0,
    count429: 0,
    avgMs: 0,
    maxMs: 0,
    ...overrides,
  };
}

export function topIpRow(overrides: Partial<TrafficTopIpRow> = {}): TrafficTopIpRow {
  return {
    sourceId: SOURCE_A,
    minute: new Date("2027-01-15T12:00:00Z"),
    ip: "203.0.113.7",
    requests: 0,
    errors4xx: 0,
    ...overrides,
  };
}

export const noHistory: HistoryReader = {
  countryFirstSeen: () => false,
  exportMedian: () => null,
};

export function run<P>(
  def: RuleDef<P>,
  data: Partial<Omit<WindowData, "settings">> & { settings?: Partial<WindowData["settings"]> } = {},
  params: Partial<P> = {},
): Finding[] {
  const window: WindowData = {
    now: data.now ?? NOW,
    events: data.events ?? [],
    traffic: data.traffic ?? [],
    topIps: data.topIps ?? [],
    sources: data.sources ?? [source(), source({ id: SOURCE_B, name: "bookworks" })],
    settings: { tunnelIps: [], allowedIps: [], ...data.settings },
    history: data.history ?? noHistory,
    truncated: data.truncated ?? [],
  };
  const effective = { def, params: def.paramsSchema.parse({ ...def.defaults, ...params }) };
  return def.evaluate(contextFor(effective, window));
}

/** Every finding's title is short and every text is non-empty (spec: titles ≤ 80 chars). */
export function expectWellFormed(findings: Finding[]) {
  for (const f of findings) {
    if (f.title.length === 0 || f.title.length > 80) throw new Error(`bad title length: ${f.title}`);
    if (f.reason.length === 0 || !f.reason.endsWith(".")) throw new Error(`bad reason: ${f.reason}`);
    if (f.eventRefs.length > 200) throw new Error("too many refs");
  }
}
