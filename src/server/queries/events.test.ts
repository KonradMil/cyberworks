import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, operators, sources } from "@/db/schema";
import { uniq } from "@/test/db";
import { decodeCursor, encodeCursor, listEvents } from "./events";

afterAll(async () => {
  await closeDb();
});

const T0 = new Date("2027-07-01T10:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
/** A random documentation-range IPv6 /64 so other test files never share the address. */
const randomIp = () => `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:${Math.floor(Math.random() * 0xffff).toString(16)}::1`;

async function newSource() {
  const [s] = await db.insert(sources).values({ name: uniq("ev"), kind: "app", environment: "production" }).returning();
  return s!;
}

function row(sourceId: string, ip: string | null, minute: number, over: Partial<typeof events.$inferInsert> = {}) {
  return { sourceId, id: randomUUID(), occurredAt: at(minute), receivedAt: at(minute), kind: "auth.login.failure", severity: "notice" as const, ip, ...over };
}

describe("listEvents", () => {

  it("names an event's account when it is a CyberWorks operator, and leaves other accounts unnamed", async () => {
    const s = await newSource();
    const known = uniq("sub");
    const stranger = uniq("sub");
    await db.insert(operators).values({ subject: known, name: "Anna Operator" });
    await db.insert(events).values([row(s.id, null, 1, { actorSub: known }), row(s.id, null, 2, { actorSub: stranger }), row(s.id, null, 3)]);
    const page = await listEvents({ sourceId: s.id });
    const bySub = new Map(page.rows.map((r) => [r.actorSub, r.operatorName]));
    expect(bySub.get(known)).toBe("Anna Operator");
    expect(bySub.get(stranger)).toBeNull();
    expect(bySub.get(null)).toBeNull();
    expect(page.rows).toHaveLength(3);
  });
  it("filters by IP (any accepted spelling) and pages with a stable cursor, ties included", async () => {
    const a = await newSource();
    const b = await newSource();
    const ip = randomIp();
    const other = randomIp();
    // 7 matching events, three of them at the very same instant (ties broken by sourceId, id).
    await db.insert(events).values([
      row(a.id, ip, 0),
      row(a.id, ip, 1),
      row(b.id, ip, 2),
      row(a.id, ip, 3),
      row(b.id, ip, 3),
      row(a.id, ip, 3),
      row(a.id, ip, 5),
      row(a.id, other, 4),
      row(a.id, null, 4),
    ]);
    const all: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listEvents({ ip: ip.toUpperCase() }, cursor, 3);
      expect(page.invalid).toEqual([]);
      for (const r of page.rows) {
        expect(r.ip).toBe(ip);
        all.push(`${r.sourceId}/${r.id}`);
      }
      // A newer event arriving between pages must not shift later pages.
      if (pages === 0) await db.insert(events).values(row(a.id, ip, 60));
      cursor = page.next;
      pages++;
    } while (cursor && pages < 10);
    expect(all).toHaveLength(7);
    expect(new Set(all).size).toBe(7);
    expect(pages).toBe(3);

    const fresh = await listEvents({ ip }, null, 100);
    expect(fresh.rows).toHaveLength(8);
    // Ordered newest first, total order on ties.
    const times = fresh.rows.map((r) => r.occurredAt.getTime());
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    // The original 7 are exactly the tail after the newer one, in the same order.
    expect(fresh.rows.slice(1).map((r) => `${r.sourceId}/${r.id}`)).toEqual(all);
  });

  it("combines source, kind, account and time range filters", async () => {
    const s = await newSource();
    const ip = randomIp();
    const sub = uniq("sub");
    await db.insert(events).values([
      row(s.id, ip, 10, { kind: "auth.login.success", actorSub: sub }),
      row(s.id, ip, 20, { kind: "auth.login.success", actorSub: sub }),
      row(s.id, ip, 30, { kind: "auth.login.failure", actorSub: sub }),
      row(s.id, ip, 40, { kind: "auth.login.success", actorKey: sub }),
    ]);
    const page = await listEvents({ sourceId: s.id, kind: "auth.login.success", actor: sub, from: at(15), to: at(41) });
    expect(page.rows.map((r) => r.occurredAt)).toEqual([at(40), at(20)]);
    expect(page.next).toBeNull();
  });

  it("reports malformed filters instead of querying with them", async () => {
    expect(await listEvents({ ip: "999.1.1.1" })).toEqual({ rows: [], next: null, invalid: ["ip"] });
    expect((await listEvents({ sourceId: "x" })).invalid).toEqual(["sourceId"]);
  });

  it("round-trips cursors and ignores foreign ones", () => {
    const c = { occurredAt: T0, sourceId: randomUUID(), id: randomUUID() };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor("garbage")).toBeNull();
    expect(decodeCursor(Buffer.from("x|y|z").toString("base64url"))).toBeNull();
  });
});
