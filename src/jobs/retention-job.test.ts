import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { alertEvents, alerts, events, mutes, ruleRuns, trafficMinutes, trafficTopIps } from "@/db/schema";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { mergeSummaries, runRetention } from "./retention-job";

const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const monthsAgo = (m: number) => {
  const d = new Date(NOW);
  d.setUTCMonth(d.getUTCMonth() - m);
  return d;
};

let sourceId = "";

beforeAll(async () => {
  sourceId = (await createSource({ name: uniq("retention"), kind: "app", environment: "test" })).source.id;
});

afterAll(async () => {
  await db.delete(trafficTopIps).where(eq(trafficTopIps.sourceId, sourceId));
  await db.delete(trafficMinutes).where(eq(trafficMinutes.sourceId, sourceId));
  await db.delete(events).where(eq(events.sourceId, sourceId));
  await closeDb();
});

async function insertEvent(occurredAt: Date, kind: string, ip: string | null) {
  const id = randomUUID();
  await db.insert(events).values({ sourceId, id, occurredAt, receivedAt: occurredAt, kind, severity: "info", ip });
  return id;
}

async function insertAlert(state: "open" | "acknowledged" | "closed", lastSeenAt: Date, eventIds: string[] = []) {
  const [row] = await db
    .insert(alerts)
    .values({
      ruleId: uniq("retention-rule"),
      groupKey: uniq("g"),
      severity: "warning",
      state,
      title: "t",
      reason: "r",
      firstSeenAt: lastSeenAt,
      lastSeenAt,
    })
    .returning({ id: alerts.id });
  if (eventIds.length > 0) {
    await db.insert(alertEvents).values(eventIds.map((eventId) => ({ alertId: row!.id, sourceId, eventId })));
  }
  return row!.id;
}

const alertRow = async (id: string) => (await db.select().from(alerts).where(eq(alerts.id, id)))[0];
const eventIds = async (ids: string[]) =>
  (await db.select({ id: events.id }).from(events).where(inArray(events.id, ids))).map((r) => r.id);
const linksOf = async (alertId: string) => db.select().from(alertEvents).where(eq(alertEvents.alertId, alertId));

describe("retention.run", () => {
  it("deletes 91-day-old events after summarising their alert, keeps 89-day-old ones", async () => {
    const old1 = await insertEvent(daysAgo(91), "auth.login.failure", "192.0.2.1");
    const old2 = await insertEvent(daysAgo(92), "auth.login.failure", "192.0.2.1");
    const old3 = await insertEvent(daysAgo(93), "http.scan", "192.0.2.2");
    const old4 = await insertEvent(daysAgo(91), "http.scan", null);
    const recent = await insertEvent(daysAgo(89), "auth.login.failure", "192.0.2.3");
    const alertId = await insertAlert("acknowledged", daysAgo(91), [old1, old2, old3, old4]);

    const result = await runRetention({ now: NOW, batchSize: 2 });

    expect(await eventIds([old1, old2, old3, old4, recent])).toEqual([recent]);
    expect(result.events).toBeGreaterThanOrEqual(4);
    expect(result.summarisedAlerts).toBeGreaterThanOrEqual(1);
    const alert = await alertRow(alertId);
    expect(alert?.summary).toEqual({
      kinds: { "auth.login.failure": 2, "http.scan": 2 },
      ips: [
        { ip: "192.0.2.1", count: 2 },
        { ip: "192.0.2.2", count: 1 },
      ],
      firstAt: daysAgo(93).toISOString(),
      lastAt: daysAgo(91).toISOString(),
    });
    expect(await linksOf(alertId)).toEqual([]);
  });

  it("summarises from what remains when some linked events are already gone; missing ones only lose their link", async () => {
    const old = await insertEvent(daysAgo(100), "ssh.login.failure", "2001:db8::1");
    const alertId = await insertAlert("open", daysAgo(1), [old, randomUUID()]);

    await runRetention({ now: NOW });
    const summary = (await alertRow(alertId))?.summary;
    expect(summary).toEqual({
      kinds: { "ssh.login.failure": 1 },
      ips: [{ ip: "2001:db8::1", count: 1 }],
      firstAt: daysAgo(100).toISOString(),
      lastAt: daysAgo(100).toISOString(),
    });

    // A later link to a missing event adds nothing to the summary; the dangling link is deleted.
    await db.insert(alertEvents).values({ alertId, sourceId, eventId: randomUUID() });
    await runRetention({ now: NOW });
    expect((await alertRow(alertId))?.summary).toEqual(summary);
    expect(await linksOf(alertId)).toEqual([]);
    await db.delete(alerts).where(eq(alerts.id, alertId));
  });

  it("folds only links past the cutoff, keeps young links and accumulates across runs", async () => {
    const old = await insertEvent(daysAgo(91), "auth.login.failure", "192.0.2.10");
    const young = await insertEvent(daysAgo(10), "http.scan", "192.0.2.10");
    const alertId = await insertAlert("open", daysAgo(10), [old, young]);

    await runRetention({ now: NOW });
    expect((await alertRow(alertId))?.summary).toEqual({
      kinds: { "auth.login.failure": 1 },
      ips: [{ ip: "192.0.2.10", count: 1 }],
      firstAt: daysAgo(91).toISOString(),
      lastAt: daysAgo(91).toISOString(),
    });
    expect((await linksOf(alertId)).map((l) => l.eventId)).toEqual([young]);
    expect(await eventIds([old, young])).toEqual([young]);

    // 85 days later the young event is past 90 days too: folded in, the summary counts both.
    await runRetention({ now: new Date(NOW.getTime() + 85 * 86_400_000) });
    expect((await alertRow(alertId))?.summary).toEqual({
      kinds: { "auth.login.failure": 1, "http.scan": 1 },
      ips: [{ ip: "192.0.2.10", count: 2 }],
      firstAt: daysAgo(91).toISOString(),
      lastAt: daysAgo(10).toISOString(),
    });
    expect(await linksOf(alertId)).toEqual([]);
    expect(await eventIds([young])).toEqual([]);
    await db.delete(alerts).where(eq(alerts.id, alertId));
  });

  it("keeps the 90-day IP tables and the 13-month tables to their cutoffs", async () => {
    await db.insert(trafficTopIps).values([
      { sourceId, minute: daysAgo(91), ip: "198.51.100.1" },
      { sourceId, minute: daysAgo(89), ip: "198.51.100.1" },
    ]);
    await db.insert(trafficMinutes).values([
      { sourceId, minute: monthsAgo(14) },
      { sourceId, minute: daysAgo(91) },
    ]);
    const [oldRun] = await db
      .insert(ruleRuns)
      .values({ startedAt: monthsAgo(14), finishedAt: monthsAgo(14) })
      .returning({ id: ruleRuns.id });
    const [keptRun] = await db
      .insert(ruleRuns)
      .values({ startedAt: monthsAgo(12), finishedAt: monthsAgo(12) })
      .returning({ id: ruleRuns.id });
    const closedOld = await insertAlert("closed", monthsAgo(14));
    const closedRecent = await insertAlert("closed", monthsAgo(12));
    const openOld = await insertAlert("open", monthsAgo(14));
    const ackOld = await insertAlert("acknowledged", monthsAgo(14));

    await runRetention({ now: NOW, batchSize: 1 });

    const topIps = await db.select().from(trafficTopIps).where(eq(trafficTopIps.sourceId, sourceId));
    expect(topIps.map((r) => r.minute.toISOString())).toEqual([daysAgo(89).toISOString()]);
    const minutes = await db.select().from(trafficMinutes).where(eq(trafficMinutes.sourceId, sourceId));
    expect(minutes.map((r) => r.minute.toISOString())).toEqual([daysAgo(91).toISOString()]);
    const runs = await db
      .select({ id: ruleRuns.id })
      .from(ruleRuns)
      .where(inArray(ruleRuns.id, [oldRun!.id, keptRun!.id]));
    expect(runs.map((r) => r.id)).toEqual([keptRun!.id]);
    expect(await alertRow(closedOld)).toBeUndefined();
    expect(await alertRow(closedRecent)).toBeDefined();
    expect(await alertRow(openOld)).toBeDefined();
    expect(await alertRow(ackOld)).toBeDefined();

    await db.delete(alerts).where(inArray(alerts.id, [closedRecent, openOld, ackOld]));
    await db.delete(ruleRuns).where(eq(ruleRuns.id, keptRun!.id));
  });

  it("purges mutes that expired more than 30 days ago; keeps younger, active and open-ended ones", async () => {
    const ruleId = uniq("retention-mute");
    const mute = (until: Date | null) => ({ ruleId, groupKey: uniq("g"), until, reason: "r", createdBy: "t" });
    const rows = await db
      .insert(mutes)
      .values([mute(daysAgo(31)), mute(daysAgo(29)), mute(new Date(NOW.getTime() + 86_400_000)), mute(null)])
      .returning({ id: mutes.id, until: mutes.until });
    const result = await runRetention({ now: NOW });
    expect(result.mutes).toBeGreaterThanOrEqual(1);
    const left = await db.select({ id: mutes.id }).from(mutes).where(eq(mutes.ruleId, ruleId));
    expect(left.map((r) => r.id).sort()).toEqual(rows.slice(1).map((r) => r.id).sort());
    await db.delete(mutes).where(eq(mutes.ruleId, ruleId));
  });
});

describe("mergeSummaries", () => {
  it("adds kinds, sums ips then keeps the top 10, spans firstAt/lastAt; null times start empty", () => {
    const base = {
      kinds: { a: 2 },
      ips: Array.from({ length: 10 }, (_, i) => ({ ip: `10.0.0.${i}`, count: 10 - i })),
      firstAt: "2026-01-02T00:00:00.000Z",
      lastAt: "2026-01-05T00:00:00.000Z",
    };
    const merged = mergeSummaries(base, {
      kinds: { a: 1, b: 3 },
      ips: [
        { ip: "10.0.0.9", count: 20 },
        { ip: "10.9.9.9", count: 2 },
      ],
      firstAt: "2026-01-01T00:00:00.000Z",
      lastAt: "2026-01-03T00:00:00.000Z",
    });
    expect(merged.kinds).toEqual({ a: 3, b: 3 });
    expect(merged.ips).toHaveLength(10);
    expect(merged.ips[0]).toEqual({ ip: "10.0.0.9", count: 21 });
    // 10.9.9.9 (2) ties with 10.0.0.8 (2) for the last place; ties go by ip, so 10.9.9.9 is cut.
    expect(merged.ips.map((r) => r.ip)).toContain("10.0.0.8");
    expect(merged.ips.map((r) => r.ip)).not.toContain("10.9.9.9");
    expect(merged.firstAt).toBe("2026-01-01T00:00:00.000Z");
    expect(merged.lastAt).toBe("2026-01-05T00:00:00.000Z");
    expect(mergeSummaries({ kinds: {}, ips: [], firstAt: null, lastAt: null }, base)).toEqual(base);
  });
});
