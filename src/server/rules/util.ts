/** Small helpers shared by rule definitions (pure). */
import { z } from "zod";
import { MAX_EVENT_REFS, type EventRef, type EventRow, type SourceRow } from "./types";

/** Event refs, most recent first, capped at {@link MAX_EVENT_REFS}. */
export function refsOf(events: readonly EventRow[]): EventRef[] {
  return [...events]
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, MAX_EVENT_REFS)
    .map((e) => ({ sourceId: e.sourceId, eventId: e.id }));
}

/** Distinct source ids, in first-seen order. */
export function sourceIdsOf(rows: readonly { sourceId: string }[]): string[] {
  return [...new Set(rows.map((r) => r.sourceId))];
}

export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key == null) continue;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const NAME_MAX_LENGTH = 40;

/** Display name of a source (falls back to its id), shortened so titles stay ≤ 80 chars. */
export function sourceName(sources: readonly SourceRow[], sourceId: string): string {
  const name = sources.find((s) => s.id === sourceId)?.name ?? sourceId;
  return name.length > NAME_MAX_LENGTH ? `${name.slice(0, NAME_MAX_LENGTH - 1)}…` : name;
}

/** Percentage with one decimal and a Polish decimal comma (`6,3`). */
export function percent(part: number, whole: number): string {
  return ((part / whole) * 100).toFixed(1).replace(".", ",");
}

/** Longest window a rule may be configured with (24 h, ruling R11: bounds what one run loads). */
export const MAX_WINDOW_MINUTES = 24 * 60;

export const windowMinutesSchema = z.number().int().min(1).max(MAX_WINDOW_MINUTES);
export const thresholdSchema = z.number().int().min(1);
