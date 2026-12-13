import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, sources, trafficMinutes, trafficTopIps } from "@/db/schema";
import { uniq } from "@/test/db";
import { topIps, trafficByHour, trafficWindowStart } from "./overview";

// A random far-future day per run (the test database keeps earlier runs), so the global sums are this run's alone.
const DAY = 24 * 3600_000;
const BASE = Date.UTC(2040, 0, 1) + Math.floor(Math.random() * 20_000) * DAY;
const at = (iso: string) => new Date(BASE + (new Date(`1970-01-0${iso}Z`).getTime() - Date.UTC(1970, 0, 1)));
const NOW = at("2T15:42:00");
const ip = (n: number) => `2001:db8:${(BASE / DAY).toString(16)}::${n}`;

afterAll(async () => {
  await closeDb();
});

describe("overview queries", () => {
  it("sums traffic into 24 hourly buckets ending with the current hour", async () => {
    const [s] = await db.insert(sources).values({ name: uniq("traffic"), kind: "app", environment: "production" }).returning();
    await db.insert(trafficMinutes).values([
      { sourceId: s!.id, minute: at("2T15:01:00"), status2xx: 10, status3xx: 2, status4xx: 3, status5xx: 1 },
      { sourceId: s!.id, minute: at("2T15:30:00"), status2xx: 5, status4xx: 1 },
      { sourceId: s!.id, minute: at("1T16:10:00"), status2xx: 7 },
      // Outside: before the first bucket.
      { sourceId: s!.id, minute: at("1T15:59:00"), status2xx: 1000 },
    ]);
    const hours = await trafficByHour(NOW);
    expect(hours).toHaveLength(24);
    expect(hours[0]!.hour).toEqual(trafficWindowStart(NOW));
    expect(hours[0]!.hour).toEqual(at("1T16:00:00"));
    expect(hours[0]).toMatchObject({ ok: 7, client4xx: 0, server5xx: 0 });
    expect(hours[23]).toMatchObject({ hour: at("2T15:00:00"), ok: 17, client4xx: 4, server5xx: 1 });
    expect(hours.slice(1, 23).every((h) => h.ok + h.client4xx + h.server5xx === 0)).toBe(true);
  });

  it("ranks addresses by HTTP requests plus security events over 24 h", async () => {
    const [s] = await db.insert(sources).values({ name: uniq("top"), kind: "server", environment: "production" }).returning();
    const minute = at("2T12:00:00");
    await db.insert(trafficTopIps).values([
      { sourceId: s!.id, minute, ip: ip(1), requests: 50, errors4xx: 40 },
      { sourceId: s!.id, minute, ip: ip(2), requests: 5, errors4xx: 0 },
    ]);
    await db.insert(events).values(
      Array.from({ length: 8 }, () => ({
        sourceId: s!.id,
        id: randomUUID(),
        occurredAt: minute,
        kind: "ssh.login.failure",
        severity: "notice" as const,
        ip: ip(3),
      })),
    );
    const top = await topIps(NOW, 5);
    expect(top.map((r) => r.ip)).toEqual([ip(1), ip(3), ip(2)]);
    expect(top[0]).toEqual({ ip: ip(1), requests: 50, errors4xx: 40, events: 0 });
    expect(top[1]).toEqual({ ip: ip(3), requests: 0, errors4xx: 0, events: 8 });
  });
});
