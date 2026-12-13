import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, uniq } from "@/test/db";
import { alerts } from "./schema";

const { db, client } = createTestDb();

afterAll(async () => {
  await client.end();
});

const uniqueViolation = { cause: { code: "23505", constraint_name: "alerts_open_rule_group_uq" } };

function openAlert(ruleId: string, groupKey: string) {
  const now = new Date();
  return {
    ruleId,
    groupKey,
    severity: "warning" as const,
    state: "open" as const,
    title: "Test alert",
    reason: "test",
    firstSeenAt: now,
    lastSeenAt: now,
    eventCount: 1,
    sourceIds: [],
  };
}

describe("alerts partial unique index (ruleId, groupKey) where state <> 'closed'", () => {
  it("rejects a second open alert for the same rule and group", async () => {
    const ruleId = uniq("rule");
    await db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.7"));
    await expect(db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.7"))).rejects.toMatchObject(uniqueViolation);
  });

  it("rejects a second alert while the first is only acknowledged", async () => {
    const ruleId = uniq("rule");
    const [first] = await db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.8")).returning();
    await db.update(alerts).set({ state: "acknowledged" }).where(eq(alerts.id, first!.id));
    await expect(db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.8"))).rejects.toMatchObject(uniqueViolation);
  });

  it("allows a new open alert after the previous one is closed", async () => {
    const ruleId = uniq("rule");
    const [first] = await db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.9")).returning();
    await db.update(alerts).set({ state: "closed" }).where(eq(alerts.id, first!.id));
    const [second] = await db.insert(alerts).values(openAlert(ruleId, "ip:203.0.113.9")).returning();
    expect(second!.id).not.toBe(first!.id);
  });

  it("allows open alerts for the same rule with different groups", async () => {
    const ruleId = uniq("rule");
    await db.insert(alerts).values(openAlert(ruleId, "ip:198.51.100.1"));
    await expect(db.insert(alerts).values(openAlert(ruleId, "ip:198.51.100.2"))).resolves.toBeDefined();
  });
});

describe("time indexes for retention and listing", () => {
  it.each([
    ["events", "events_occurred_at_idx", "(occurred_at)"],
    ["traffic_minutes", "traffic_minutes_minute_idx", "(minute)"],
    ["traffic_top_ips", "traffic_top_ips_minute_idx", "(minute)"],
  ])("%s has %s on %s", async (table, name, columns) => {
    const rows = await db.execute<{ indexdef: string }>(
      sql`select indexdef from pg_indexes where schemaname = 'public' and tablename = ${table} and indexname = ${name}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toContain(`USING btree ${columns}`);
  });
});
