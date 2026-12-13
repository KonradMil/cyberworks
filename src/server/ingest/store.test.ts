import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, trafficMinutes, trafficTopIps } from "@/db/schema";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import type { NormalisedEvent } from "./contract";
import { storeEvents } from "./store";

afterAll(() => closeDb());

function event(overrides: Partial<NormalisedEvent> = {}): NormalisedEvent {
  return {
    id: randomUUID(),
    occurredAt: new Date(),
    kind: "auth.login.failure",
    severity: "warning",
    ip: "203.0.113.7",
    userAgent: "curl/8",
    actorSub: null,
    actorKey: null,
    actorRole: null,
    actorName: "root",
    target: "/login",
    attributes: {},
    ...overrides,
  };
}

async function newSource() {
  return (await createSource({ name: uniq("store"), kind: "app", environment: "test" })).source;
}

function summary(minute: string, s: { ok: number; e4: number; avg: number; max: number; ips: [string, number, number][] }) {
  return event({
    kind: "http.summary",
    severity: "info",
    ip: null,
    actorName: null,
    attributes: {
      minute,
      status: { "2xx": s.ok, "3xx": 0, "4xx": s.e4, "5xx": 0 },
      counts: { "401": s.e4, "403": 0, "404": 0, "429": 0 },
      avgMs: s.avg,
      maxMs: s.max,
      topIps: s.ips.map(([ip, requests, errors4xx]) => ({ ip, requests, errors4xx })),
    },
  });
}

describe("storeEvents", () => {
  it("same batch twice: first all accepted, second all duplicate, no duplicate rows (Review Focus 1)", async () => {
    const source = await newSource();
    const batch = [event(), event(), event()];
    const first = await storeEvents(source.id, batch);
    expect(first).toEqual(batch.map((e) => ({ id: e.id, status: "accepted" })));
    const second = await storeEvents(source.id, batch);
    expect(second).toEqual(batch.map((e) => ({ id: e.id, status: "duplicate" })));
    const rows = await db.select().from(events).where(eq(events.sourceId, source.id));
    expect(rows).toHaveLength(3);
  });

  it("partially accepted batch retried: old ids duplicate, new ids accepted, in order", async () => {
    const source = await newSource();
    const a = event();
    const b = event();
    await storeEvents(source.id, [a]);
    const result = await storeEvents(source.id, [b, a]);
    expect(result).toEqual([
      { id: b.id, status: "accepted" },
      { id: a.id, status: "duplicate" },
    ]);
  });

  it("duplicate id within one batch: first accepted, later duplicate", async () => {
    const source = await newSource();
    const a = event();
    const result = await storeEvents(source.id, [a, { ...a, target: "/other" }]);
    expect(result).toEqual([
      { id: a.id, status: "accepted" },
      { id: a.id, status: "duplicate" },
    ]);
    const rows = await db.select().from(events).where(eq(events.sourceId, source.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.target).toBe("/login");
  });

  it("same event id from different sources is not a duplicate", async () => {
    const s1 = await newSource();
    const s2 = await newSource();
    const a = event();
    expect((await storeEvents(s1.id, [a]))[0]!.status).toBe("accepted");
    expect((await storeEvents(s2.id, [a]))[0]!.status).toBe("accepted");
  });

  it("stores all fields, receivedAt and actorName; geo nulls without mmdb files", async () => {
    const source = await newSource();
    const e = event({ actorSub: "sub-1", actorRole: "admin", attributes: { path: "/x" } });
    const receivedAt = new Date("2026-12-13T10:00:00.000Z");
    await storeEvents(source.id, [e], receivedAt);
    const [row] = await db.select().from(events).where(and(eq(events.sourceId, source.id), eq(events.id, e.id)));
    expect(row).toMatchObject({
      kind: "auth.login.failure",
      severity: "warning",
      ip: "203.0.113.7",
      userAgent: "curl/8",
      actorSub: "sub-1",
      actorRole: "admin",
      actorName: "root",
      target: "/login",
      attributes: { path: "/x" },
      country: null,
      asn: null,
    });
    expect(row!.receivedAt.toISOString()).toBe(receivedAt.toISOString());
    expect(row!.occurredAt.toISOString()).toBe(e.occurredAt.toISOString());
  });

  it("http.summary is stored as an event and upserted into trafficMinutes / trafficTopIps", async () => {
    const source = await newSource();
    const first = summary("2026-12-13T10:05:00.000Z", { ok: 90, e4: 10, avg: 100, max: 400, ips: [["203.0.113.1", 50, 5]] });
    const result = await storeEvents(source.id, [first]);
    expect(result[0]!.status).toBe("accepted");
    expect(await db.select().from(events).where(eq(events.sourceId, source.id))).toHaveLength(1);

    let [minute] = await db.select().from(trafficMinutes).where(eq(trafficMinutes.sourceId, source.id));
    expect(minute).toMatchObject({ status2xx: 90, status4xx: 10, count401: 10, avgMs: 100, maxMs: 400 });
    expect(minute!.minute.toISOString()).toBe("2026-12-13T10:05:00.000Z");

    // Second summary for the same minute (seconds truncated): counters add, avg request-weighted, max = max.
    const second = summary("2026-12-13T10:05:30.000Z", { ok: 300, e4: 0, avg: 200, max: 300, ips: [["203.0.113.1", 10, 0], ["203.0.113.2", 5, 1]] });
    await storeEvents(source.id, [second]);
    [minute] = await db.select().from(trafficMinutes).where(eq(trafficMinutes.sourceId, source.id));
    expect(minute).toMatchObject({ status2xx: 390, status4xx: 10, count401: 10, avgMs: 175, maxMs: 400 });

    const ips = await db.select().from(trafficTopIps).where(eq(trafficTopIps.sourceId, source.id)).orderBy(trafficTopIps.ip);
    expect(ips.map((r) => [r.ip, r.requests, r.errors4xx])).toEqual([
      ["203.0.113.1", 60, 5],
      ["203.0.113.2", 5, 1],
    ]);

    // Retried summary is a duplicate and must not be counted twice.
    expect((await storeEvents(source.id, [second]))[0]!.status).toBe("duplicate");
    [minute] = await db.select().from(trafficMinutes).where(eq(trafficMinutes.sourceId, source.id));
    expect(minute!.status2xx).toBe(390);
  });

  it("http.summary with the same top IP twice (after normalisation) sums them, no crash", async () => {
    const source = await newSource();
    const e = summary("2026-12-13T11:00:00.000Z", { ok: 5, e4: 0, avg: 1, max: 1, ips: [["198.51.100.1", 2, 0], ["198.51.100.1", 3, 1]] });
    await storeEvents(source.id, [e]);
    const ips = await db.select().from(trafficTopIps).where(eq(trafficTopIps.sourceId, source.id));
    expect(ips.map((r) => [r.ip, r.requests, r.errors4xx])).toEqual([["198.51.100.1", 5, 1]]);
  });

  it("empty input returns empty result", async () => {
    const source = await newSource();
    expect(await storeEvents(source.id, [])).toEqual([]);
  });
});
