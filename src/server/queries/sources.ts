/**
 * Read models of sources for the panel (Przegląd, Źródła). Key rows expose only display data (prefix and dates) –
 * never the hash, and the key itself is not stored at all.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { events, sourceKeys, sources } from "@/db/schema";
import { INTERNAL_SOURCE_NAME } from "@/server/sources/service";
import { isUuid } from "./util";

/**
 * `alive` – reported within 3× its expected interval; `silent` – not, or never; `dropping` – reported lost events
 * (`custom.source.dropped`) in the last 24 h; `internal` – CyberWorks' own source (no agent); `disabled`.
 */
export type SourceStatus = "alive" | "silent" | "dropping" | "internal" | "disabled";

/** How many expected intervals may pass before a source counts as silent (decision: 3×). */
export const SILENT_AFTER_INTERVALS = 3;
/** How far back a reported drop marks a source as dropping. */
export const DROPPING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Worst first: a silent source sends nothing at all, a dropping one loses part of it. */
const STATUS_ORDER: readonly SourceStatus[] = ["silent", "dropping", "alive", "disabled", "internal"];

export function compareStatus(a: SourceStatus, b: SourceStatus): number {
  return STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b);
}

/** The worst status that applies (pure). */
export function sourceStatus(
  source: {
    name: string;
    lastSeenAt: Date | null;
    expectedIntervalSeconds: number;
    disabledAt: Date | null;
    droppedRecently: boolean;
  },
  now: Date,
): SourceStatus {
  if (source.name === INTERNAL_SOURCE_NAME) return "internal";
  if (source.disabledAt) return "disabled";
  const limitMs = SILENT_AFTER_INTERVALS * source.expectedIntervalSeconds * 1000;
  if (!source.lastSeenAt || now.getTime() - source.lastSeenAt.getTime() > limitMs) return "silent";
  if (source.droppedRecently) return "dropping";
  return "alive";
}

export interface SourceSummary {
  id: string;
  name: string;
  kind: "app" | "server";
  environment: string;
  expectedIntervalSeconds: number;
  lastSeenAt: Date | null;
  agentVersion: string | null;
  droppedTotal: number;
  createdAt: Date;
  disabledAt: Date | null;
  status: SourceStatus;
}

export interface SourceKeyView {
  id: string;
  prefix: string;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** Usable right now (not revoked, not past its rotation grace period). */
  active: boolean;
}

/** Ids of sources that reported dropped events since `now − 24 h` (by arrival). */
async function droppingSourceIds(now: Date, ids?: string[]): Promise<Set<string>> {
  const since = new Date(now.getTime() - DROPPING_WINDOW_MS);
  const rows = await db
    .selectDistinct({ sourceId: events.sourceId })
    .from(events)
    .where(
      and(
        eq(events.kind, "custom.source.dropped"),
        gte(events.receivedAt, since),
        ids ? inArray(events.sourceId, ids) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.sourceId));
}

const summaryColumns = {
  id: sources.id,
  name: sources.name,
  kind: sources.kind,
  environment: sources.environment,
  expectedIntervalSeconds: sources.expectedIntervalSeconds,
  lastSeenAt: sources.lastSeenAt,
  agentVersion: sources.agentVersion,
  droppedTotal: sources.droppedTotal,
  createdAt: sources.createdAt,
  disabledAt: sources.disabledAt,
};

/** All sources with their status, worst status first, then by name. */
export async function listSources(now: Date = new Date()): Promise<SourceSummary[]> {
  const rows = await db.select(summaryColumns).from(sources);
  const dropping = await droppingSourceIds(now);
  return rows
    .map((s) => ({ ...s, status: sourceStatus({ ...s, droppedRecently: dropping.has(s.id) }, now) }))
    .sort((a, b) => compareStatus(a.status, b.status) || a.name.localeCompare(b.name, "pl"));
}

/** Id → name of every source (filters, labels). */
export async function sourceNames(): Promise<{ id: string; name: string }[]> {
  return db.select({ id: sources.id, name: sources.name }).from(sources).orderBy(sources.name);
}

export interface SourceDetail extends SourceSummary {
  keys: SourceKeyView[];
}

/** One source with its keys (newest first); null when it does not exist. */
export async function getSource(id: string, now: Date = new Date()): Promise<SourceDetail | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select(summaryColumns).from(sources).where(eq(sources.id, id));
  if (!row) return null;
  const dropping = await droppingSourceIds(now, [id]);
  const keys = await db
    .select({
      id: sourceKeys.id,
      prefix: sourceKeys.prefix,
      createdAt: sourceKeys.createdAt,
      expiresAt: sourceKeys.expiresAt,
      revokedAt: sourceKeys.revokedAt,
    })
    .from(sourceKeys)
    .where(eq(sourceKeys.sourceId, id))
    .orderBy(desc(sourceKeys.createdAt));
  return {
    ...row,
    status: sourceStatus({ ...row, droppedRecently: dropping.has(id) }, now),
    keys: keys.map((k) => ({
      ...k,
      active: k.revokedAt === null && (k.expiresAt === null || k.expiresAt.getTime() > now.getTime()),
    })),
  };
}
