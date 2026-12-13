import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { alertEvents, alerts, events, mutes } from "@/db/schema";
import type { Severity } from "@/server/ingest/contract";
import type { EventRef, Finding } from "@/server/rules/types";
import { ensureInternalSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { acknowledge, applyFindings, close, mute } from "./service";

const NOW = new Date("2027-04-14T10:00:30Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const SOURCE = randomUUID();

function refs(n: number): EventRef[] {
  return Array.from({ length: n }, () => ({ sourceId: SOURCE, eventId: randomUUID() }));
}

function finding(groupKey: string, over: Partial<Finding> = {}): Finding {
  const eventRefs = over.eventRefs ?? refs(3);
  return {
    groupKey,
    title: "Tytuł",
    reason: "Przyczyna.",
    severity: "warning",
    eventRefs,
    eventCount: eventRefs.length,
    sourceIds: [SOURCE],
    ...over,
  };
}

async function alertById(id: string) {
  const [row] = await db.select().from(alerts).where(eq(alerts.id, id));
  return row!;
}

async function linkCount(alertId: string) {
  return (await db.select().from(alertEvents).where(eq(alertEvents.alertId, alertId))).length;
}

async function openAlerts(ruleId: string, groupKey: string) {
  return db
    .select()
    .from(alerts)
    .where(and(eq(alerts.ruleId, ruleId), eq(alerts.groupKey, groupKey)));
}

afterAll(async () => {
  await closeDb();
});

describe("applyFindings", () => {
  it("opens one alert per (rule, key) and folds later findings into it", async () => {
    const ruleId = uniq("rule");
    const first = refs(5);
    const r1 = await applyFindings(ruleId, [finding("ip:203.0.113.1", { eventRefs: first, title: "Pierwszy" })], NOW);
    expect(r1.opened).toHaveLength(1);
    expect(r1.escalated).toEqual([]);
    const id = r1.opened[0]!;

    // Overlapping window: 3 of the 5 refs again plus 4 new ones.
    const second = [...refs(4), ...first.slice(0, 3)];
    const r2 = await applyFindings(
      ruleId,
      [finding("ip:203.0.113.1", { eventRefs: second, title: "Drugi", reason: "Nowa przyczyna.", sourceIds: [randomUUID()] })],
      later(1),
    );
    expect(r2).toEqual({ opened: [], escalated: [], errors: [] });

    const alert = await alertById(id);
    expect(alert.state).toBe("open");
    // Distinct events ever linked: 5 + 4 new – never the sum of window counts (5 + 7).
    expect(alert.eventCount).toBe(9);
    expect(await linkCount(id)).toBe(9);
    expect(alert.title).toBe("Drugi");
    expect(alert.reason).toBe("Nowa przyczyna.");
    expect(alert.firstSeenAt).toEqual(NOW);
    expect(alert.lastSeenAt).toEqual(later(1));
    expect(alert.sourceIds).toHaveLength(2);
    expect(await openAlerts(ruleId, "ip:203.0.113.1")).toHaveLength(1);
  });

  it("caps linked events at 200 and keeps eventCount at least the window count", async () => {
    const ruleId = uniq("rule");
    const [id] = (await applyFindings(ruleId, [finding("k", { eventRefs: refs(150) })], NOW)).opened;
    await applyFindings(ruleId, [finding("k", { eventRefs: refs(150) })], later(1));
    expect(await linkCount(id!)).toBe(200);
    expect((await alertById(id!)).eventCount).toBe(200);

    // A window count far above the refs (flood): the count follows it, links stay capped.
    await applyFindings(ruleId, [finding("k", { eventRefs: refs(200), eventCount: 12_000 })], later(2));
    expect(await linkCount(id!)).toBe(200);
    expect((await alertById(id!)).eventCount).toBe(12_000);
  });

  it("counts traffic findings without event refs by their window count", async () => {
    const ruleId = uniq("rule");
    const [id] = (await applyFindings(ruleId, [finding("source:x", { eventRefs: [], eventCount: 340 })], NOW)).opened;
    expect((await alertById(id!)).eventCount).toBe(340);
    expect(await linkCount(id!)).toBe(0);
  });

  it("skips findings of a muted key while the mute lasts", async () => {
    const ruleId = uniq("rule");
    await db.insert(mutes).values([
      { ruleId, groupKey: "forever", until: null, reason: "test", createdBy: "op" },
      { ruleId, groupKey: "for-now", until: later(5), reason: "test", createdBy: "op" },
      { ruleId, groupKey: "expired", until: NOW, reason: "test", createdBy: "op" },
    ]);
    const result = await applyFindings(ruleId, [finding("forever"), finding("for-now"), finding("expired")], NOW);
    expect(result.opened).toHaveLength(1);
    expect(await openAlerts(ruleId, "forever")).toEqual([]);
    expect(await openAlerts(ruleId, "for-now")).toEqual([]);
    expect(await openAlerts(ruleId, "expired")).toHaveLength(1);

    // After the timed mute ends, the key alerts again.
    expect((await applyFindings(ruleId, [finding("for-now")], later(6))).opened).toHaveLength(1);
  });

  it("keeps applying the other findings when one fails and reports the committed ones", async () => {
    const ruleId = uniq("rule");
    const result = await applyFindings(
      ruleId,
      [finding("a"), finding("bad", { severity: "bogus" as Severity }), finding("c")],
      NOW,
    );
    expect(result.opened).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^bad: /);
    expect(await openAlerts(ruleId, "a")).toHaveLength(1);
    expect(await openAlerts(ruleId, "c")).toHaveLength(1);
    expect(await openAlerts(ruleId, "bad")).toEqual([]);
  });

  it("opens a new alert after the previous one was closed", async () => {
    const ruleId = uniq("rule");
    const [first] = (await applyFindings(ruleId, [finding("k")], NOW)).opened;
    await close(first!, "op-sub", "fałszywy alarm");
    const [second] = (await applyFindings(ruleId, [finding("k")], later(1))).opened;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((await alertById(first!)).state).toBe("closed");
    expect((await alertById(second!)).state).toBe("open");
  });

  it("keeps updating an acknowledged alert instead of opening a new one", async () => {
    const ruleId = uniq("rule");
    const [id] = (await applyFindings(ruleId, [finding("k")], NOW)).opened;
    await acknowledge(id!, "op-sub");
    const r = await applyFindings(ruleId, [finding("k")], later(1));
    expect(r.opened).toEqual([]);
    const alert = await alertById(id!);
    expect(alert.state).toBe("acknowledged");
    expect(alert.eventCount).toBe(6);
  });

  it("raises severity only upwards and reports a rise above the notified severity as escalated", async () => {
    const ruleId = uniq("rule");
    const at = (severity: Severity, minute: number) => applyFindings(ruleId, [finding("k", { severity })], later(minute));
    const [id] = (await at("info", 0)).opened;
    expect((await at("info", 1)).escalated).toEqual([]);

    expect(await at("critical", 2)).toEqual({ opened: [], escalated: [id], errors: [] });
    expect((await alertById(id!)).severity).toBe("critical");

    // Same or lower severity later: no escalation, severity stays critical.
    expect((await at("critical", 3)).escalated).toEqual([]);
    expect((await at("warning", 4)).escalated).toEqual([]);
    expect((await alertById(id!)).severity).toBe("critical");
  });

  it("does not escalate a rise that stays at or below the severity already notified", async () => {
    const ruleId = uniq("rule");
    const [id] = (await applyFindings(ruleId, [finding("k", { severity: "info" })], NOW)).opened;
    await db.update(alerts).set({ notifiedSeverity: "warning" }).where(eq(alerts.id, id!));
    expect((await applyFindings(ruleId, [finding("k", { severity: "warning" })], later(1))).escalated).toEqual([]);
    expect((await applyFindings(ruleId, [finding("k", { severity: "critical" })], later(2))).escalated).toEqual([id]);
  });
});

describe("operator actions", () => {
  async function settingEvents(by: string) {
    const source = await ensureInternalSource();
    return db
      .select()
      .from(events)
      .where(and(eq(events.sourceId, source.id), eq(events.kind, "panel.setting.changed"), eq(events.actorSub, by)));
  }

  it("acknowledges and closes with the author and records each change", async () => {
    const ruleId = uniq("rule");
    const by = uniq("sub");
    const [id] = (await applyFindings(ruleId, [finding("k")], NOW)).opened;

    expect(await acknowledge(id!, by)).toBe(true);
    let alert = await alertById(id!);
    expect(alert.state).toBe("acknowledged");
    expect(alert.acknowledgedBy).toBe(by);

    expect(await close(id!, by, "Sprawdzone, to nasz test.")).toBe(true);
    alert = await alertById(id!);
    expect(alert.state).toBe("closed");
    expect(alert.closedBy).toBe(by);
    expect(alert.note).toBe("Sprawdzone, to nasz test.");

    // A closed alert cannot be acknowledged or closed again.
    expect(await acknowledge(id!, by)).toBe(false);
    expect(await close(id!, by)).toBe(false);

    const recorded = await settingEvents(by);
    expect(recorded.map((e) => e.attributes).sort((a, b) => String(a.action).localeCompare(String(b.action)))).toEqual([
      { action: "alert.acknowledge", alertId: id },
      { action: "alert.close", alertId: id },
    ]);
  });

  it("mutes a key with the author and records it without the free-text reason", async () => {
    const ruleId = uniq("rule");
    const by = uniq("sub");
    const until = later(60);
    const id = await mute({ ruleId, groupKey: "ip:198.51.100.7", until, reason: "nasz skaner", by });
    const [row] = await db.select().from(mutes).where(eq(mutes.id, id));
    expect(row).toMatchObject({ ruleId, groupKey: "ip:198.51.100.7", until, reason: "nasz skaner", createdBy: by });

    expect((await applyFindings(ruleId, [finding("ip:198.51.100.7")], NOW)).opened).toEqual([]);

    const recorded = await settingEvents(by);
    expect(recorded.map((e) => e.attributes)).toEqual([
      { action: "mute.create", ruleId, groupKey: "ip:198.51.100.7" },
    ]);
  });
});
