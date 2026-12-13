import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { alertEvents, alerts, events, ruleRuns, trafficMinutes, trafficTopIps } from "@/db/schema";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { runRetention } from "./retention-job";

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

  it("summarises from what remains when some linked events are already gone, and only once", async () => {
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

    // A later link (summary already written) is not re-summarised; its dangling link is cleaned up.
    await db.insert(alertEvents).values({ alertId, sourceId, eventId: randomUUID() });
    await runRetention({ now: NOW });
    expect((await alertRow(alertId))?.summary).toEqual(summary);
    expect(await linksOf(alertId)).toEqual([]);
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
});
