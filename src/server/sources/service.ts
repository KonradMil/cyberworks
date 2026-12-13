/** Sources and their ingest keys. */
import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { events, sourceKeys, sources, type SourceKind } from "@/db/schema";
import { generateKey, hashKey, keyPrefix, parseBearer } from "./keys";

export type Source = typeof sources.$inferSelect;

/** How long the previous key keeps working after a rotation. */
export const ROTATION_GRACE_MS = 24 * 60 * 60 * 1000;

export async function createSource(input: {
  name: string;
  kind: SourceKind;
  environment: string;
  expectedIntervalSeconds?: number;
}): Promise<{ source: Source; key: string }> {
  return db.transaction(async (tx) => {
    const [source] = await tx
      .insert(sources)
      .values({
        name: input.name,
        kind: input.kind,
        environment: input.environment,
        ...(input.expectedIntervalSeconds !== undefined ? { expectedIntervalSeconds: input.expectedIntervalSeconds } : {}),
      })
      .returning();
    const key = generateKey();
    await tx.insert(sourceKeys).values({ sourceId: source!.id, keyHash: hashKey(key), prefix: keyPrefix(key) });
    return { source: source!, key };
  });
}

/** Issues a new key; keys without an expiry (the active ones) keep working for {@link ROTATION_GRACE_MS}. */
export async function rotateKey(sourceId: string, now: Date = new Date()): Promise<{ key: string }> {
  const graceEnd = new Date(now.getTime() + ROTATION_GRACE_MS);
  return db.transaction(async (tx) => {
    await tx
      .update(sourceKeys)
      .set({ expiresAt: graceEnd })
      .where(and(eq(sourceKeys.sourceId, sourceId), isNull(sourceKeys.revokedAt), isNull(sourceKeys.expiresAt)));
    const key = generateKey();
    await tx.insert(sourceKeys).values({ sourceId, keyHash: hashKey(key), prefix: keyPrefix(key) });
    return { key };
  });
}

export async function revokeKey(keyId: string, now: Date = new Date()): Promise<void> {
  await db
    .update(sourceKeys)
    .set({ revokedAt: now })
    .where(and(eq(sourceKeys.id, keyId), isNull(sourceKeys.revokedAt)));
}

/** The source of a valid `Bearer ww_…` key; null for missing/malformed/unknown/revoked/expired keys or disabled sources. */
export async function authenticateKey(authorizationHeader: string | null, now: Date): Promise<Source | null> {
  const key = parseBearer(authorizationHeader);
  if (!key) return null;
  const [row] = await db
    .select({ source: sources })
    .from(sourceKeys)
    .innerJoin(sources, eq(sources.id, sourceKeys.sourceId))
    .where(
      and(
        eq(sourceKeys.keyHash, hashKey(key)),
        isNull(sourceKeys.revokedAt),
        or(isNull(sourceKeys.expiresAt), gt(sourceKeys.expiresAt, now)),
        isNull(sources.disabledAt),
      ),
    )
    .limit(1);
  return row?.source ?? null;
}

/** Marks the source as seen (any authenticated ingest request counts as a report). */
export async function touchSource(sourceId: string, now: Date): Promise<void> {
  await db.update(sources).set({ lastSeenAt: now }).where(eq(sources.id, sourceId));
}

/**
 * Heartbeat: sets `lastSeenAt` and `agentVersion`, adds `dropped` to `droppedTotal`, and when `dropped > 0` stores
 * an internal `custom.source.dropped` event so rules and the event list see the loss.
 */
export async function recordHeartbeat(
  sourceId: string,
  heartbeat: { version: string; dropped: number },
  now: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(sources)
      .set({
        lastSeenAt: now,
        agentVersion: heartbeat.version,
        droppedTotal: sql`${sources.droppedTotal} + ${heartbeat.dropped}`,
      })
      .where(eq(sources.id, sourceId));
    if (heartbeat.dropped > 0) {
      await tx.insert(events).values({
        sourceId,
        id: randomUUID(),
        occurredAt: now,
        receivedAt: now,
        kind: "custom.source.dropped",
        severity: "warning",
        attributes: { dropped: heartbeat.dropped, version: heartbeat.version },
      });
    }
  });
}

/** Name of WatchWorks' own source (panel sign-ins, later settings changes). */
export const INTERNAL_SOURCE_NAME = "watchworks";

/**
 * WatchWorks' own source (`watchworks`, kind `app`, environment `production`), created on first use without any
 * key – nothing outside this process can send events as it. Idempotent and safe under concurrency.
 */
export async function ensureInternalSource(): Promise<Source> {
  await db
    .insert(sources)
    .values({ name: INTERNAL_SOURCE_NAME, kind: "app", environment: "production" })
    .onConflictDoNothing({ target: sources.name });
  const [source] = await db.select().from(sources).where(eq(sources.name, INTERNAL_SOURCE_NAME)).limit(1);
  if (!source) throw new Error("internal source missing after insert");
  return source;
}
