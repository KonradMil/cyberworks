import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, ruleSettings, settings, sources, trafficMinutes, trafficTopIps } from "@/db/schema";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { evaluateRule } from "./context";
import { effectiveRules, getRule, resolveParams } from "./registry";
import type { EventRow } from "./types";
import { loadRuleSettings, loadWindow, prefixPattern } from "./window";

// A fixed instant far from other tests' data (they use the real clock).
const NOW = new Date("2027-02-10T12:00:30Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
const DAY = 24 * 3600;

let sourceId = "";
let otherSourceId = "";
let savedSettings: { key: string; value: unknown }[] = [];
let savedRuleSettings: (typeof ruleSettings.$inferSelect)[] = [];

async function insert(rows: Partial<typeof events.$inferInsert>[]) {
  const values = rows.map((r) => ({
    sourceId,
    id: randomUUID(),
    occurredAt: ago(30),
    kind: "auth.login.failure",
    severity: "info" as const,
    ...r,
    // Arrived without delay unless the test says otherwise.
    receivedAt: r.receivedAt ?? r.occurredAt ?? ago(30),
  }));
  await db.insert(events).values(values);
  return values;
}

const ours = (rows: EventRow[]) => rows.filter((e) => e.sourceId === sourceId || e.sourceId === otherSourceId);

beforeAll(async () => {
  sourceId = (await createSource({ name: uniq("rules"), kind: "server", environment: "test" })).source.id;
  otherSourceId = (await createSource({ name: uniq("rules"), kind: "server", environment: "test" })).source.id;
  savedSettings = await db.select().from(settings).where(inArray(settings.key, ["tunnelIps", "allowedIps"]));
  savedRuleSettings = await db.select().from(ruleSettings);
});

afterAll(async () => {
  await db.delete(settings).where(inArray(settings.key, ["tunnelIps", "allowedIps"]));
  if (savedSettings.length > 0) await db.insert(settings).values(savedSettings);
  await db.delete(ruleSettings);
  if (savedRuleSettings.length > 0) await db.insert(ruleSettings).values(savedRuleSettings);
  await closeDb();
});

describe("loadWindow", () => {
  it("loads each kind over the longest window that wants it, nothing older, nothing beyond the future margin", async () => {
    const inside = await insert([
      { kind: "auth.login.failure", occurredAt: ago(9 * 60) },
      { kind: "crowdsec.decision", occurredAt: ago(23 * 3600), ip: "203.0.113.9" },
      { kind: "auth.login.success", occurredAt: ago(29 * 60) },
    ]);
    const outside = await insert([
      { kind: "auth.login.failure", occurredAt: ago(33 * 60) }, // the longest failure window is 30 + 2 min
      { kind: "crowdsec.decision", occurredAt: ago(25 * 3600), ip: "203.0.113.9" },
      { kind: "auth.lockout", occurredAt: ago(10) }, // no rule reads it
      { kind: "auth.login.failure", occurredAt: new Date(NOW.getTime() + 6 * 60_000) },
    ]);
    const window = await loadWindow(await effectiveRules(NOW), NOW);
    const ids = new Set(ours(window.events).map((e) => e.id));
    for (const e of inside) expect(ids.has(e.id)).toBe(true);
    for (const e of outside) expect(ids.has(e.id)).toBe(false);
    expect(window.sources.some((s) => s.id === sourceId)).toBe(true);
  });

  it("end to end: 10 failures on one account → login-failures-account finding", async () => {
    const sub = uniq("sub");
    const rows = await insert(Array.from({ length: 10 }, (_, i) => ({ actorSub: sub, occurredAt: ago(60 + i) })));
    const rules = await effectiveRules(NOW);
    const window = await loadWindow(rules, NOW);
    const rule = rules.find((r) => r.def.id === "login-failures-account")!;
    const finding = evaluateRule(rule, window).find((f) => f.groupKey === `account:${sub}`);
    expect(finding).toMatchObject({ eventCount: 10, sourceIds: [sourceId] });
    expect(new Set(finding!.eventRefs.map((r) => r.eventId))).toEqual(new Set(rows.map((r) => r.id)));
  });

  it("selects by arrival time: a buffered outside-tunnel SSH login (occurred 3 h ago, arrived 1 min ago) fires (R9)", async () => {
    await db.delete(settings).where(inArray(settings.key, ["tunnelIps", "allowedIps"]));
    await db.insert(settings).values({ key: "tunnelIps", value: ["10.8.0.1"] });
    const ip = `2001:db8::${randomInt(0x1000, 0x10000).toString(16)}:1`;
    const [late] = await insert([{ kind: "ssh.login.success", ip, actorName: "root", occurredAt: ago(3 * 3600), receivedAt: ago(60) }]);
    const [stale] = await insert([{ kind: "auth.login.failure", occurredAt: ago(60), receivedAt: ago(40 * 60) }]);
    const rules = await effectiveRules(NOW);
    const window = await loadWindow(rules, NOW);
    const ids = new Set(window.events.map((e) => e.id));
    expect(ids.has(late!.id)).toBe(true);
    expect(ids.has(stale!.id)).toBe(false); // arrived before every failure window
    const finding = evaluateRule(rules.find((r) => r.def.id === "ssh-admin-outside-tunnel")!, window).find((f) => f.groupKey === `ip:${ip}`);
    expect(finding).toMatchObject({ severity: "critical", eventRefs: [{ sourceId, eventId: late!.id }] });
    await db.delete(settings).where(eq(settings.key, "tunnelIps"));
  });

  it("caps each kind at maxRowsPerKind, keeping the newest by arrival, and reports the kind (R11)", async () => {
    // Fresh instant: only this test's rows of these kinds arrive in its windows.
    const now = new Date(NOW.getTime() + 3 * DAY * 1000 + randomInt(0, 1_000_000) * 1000);
    const at = (s: number) => new Date(now.getTime() - s * 1000);
    const sub = uniq("sub");
    const flood = await insert(Array.from({ length: 8 }, (_, i) => ({ actorSub: sub, occurredAt: at(10 + i), receivedAt: at(10 + i) })));
    await insert([{ kind: "data.export", actorSub: sub, attributes: { records: 7, format: "csv" }, occurredAt: at(5), receivedAt: at(5) }]);
    const rules = await effectiveRules(now);
    const window = await loadWindow(rules, now, { maxRowsPerKind: 5 });
    expect(window.truncated).toEqual(["auth.login.failure"]);
    const failures = window.events.filter((e) => e.kind === "auth.login.failure");
    expect(failures.map((e) => e.id)).toEqual(flood.slice(0, 5).map((e) => e.id));
    // Only the attribute keys rules declare are loaded.
    expect(window.events.find((e) => e.kind === "data.export")?.attributes).toEqual({ records: 7 });
    expect(failures[0]!.attributes).toEqual({});
    expect((await loadWindow(rules, now)).truncated).toEqual([]);
  });

  it("loads kind prefixes (custom.serverworks.*) with severity, each event once, and reports a capped prefix", async () => {
    const now = new Date(NOW.getTime() + 5 * DAY * 1000 + randomInt(0, 1_000_000) * 1000);
    const at = (s: number) => new Date(now.getTime() - s * 1000);
    const target = uniq("app");
    // The ServerWorks source (by name; shared by test files, created once).
    const [existing] = await db.select({ id: sources.id }).from(sources).where(eq(sources.name, "serverworks"));
    const swSource = existing?.id ?? (await createSource({ name: "serverworks", kind: "app", environment: "test" })).source.id;
    const [failed, down] = await insert([
      { sourceId: swSource, kind: "custom.serverworks.deploy.failed", severity: "warning", target, occurredAt: at(20) },
      { sourceId: swSource, kind: "custom.serverworks.deploy.site_down", severity: "critical", target, occurredAt: at(10) },
    ]);
    // Stored from another source (before ingest refused it): loaded, but raises nothing.
    await insert([{ kind: "custom.serverworks.deploy.failed", severity: "critical", target: `${target}-foreign`, occurredAt: at(15) }]);
    const [other, old] = await insert([
      { kind: "custom.serverworksx.deploy.failed", severity: "critical", target, occurredAt: at(10) },
      { kind: "custom.serverworks.deploy.failed", severity: "critical", target, occurredAt: at(11 * 60) },
    ]);
    const rules = await effectiveRules(now);
    const window = await loadWindow(rules, now);
    const mine = window.events.filter((e) => e.target === target);
    expect(mine.map((e) => e.id).sort()).toEqual([failed!.id, down!.id].sort());
    expect(mine.find((e) => e.id === down!.id)?.severity).toBe("critical");
    expect(mine.some((e) => e.id === other!.id || e.id === old!.id)).toBe(false);
    const findings = evaluateRule(rules.find((r) => r.def.id === "serverworks-reported")!, window).filter((f) =>
      f.groupKey.includes(`|target:${target}`),
    );
    expect(findings.map((f) => [f.groupKey, f.severity]).sort()).toEqual([
      [`kind:custom.serverworks.deploy.failed|target:${target}`, "warning"],
      [`kind:custom.serverworks.deploy.site_down|target:${target}`, "critical"],
    ]);

    // An exact kind that also matches the prefix is loaded once; a flood over the cap names the prefix.
    const both = [...rules, { def: { ...rules[0]!.def, id: "exact", kinds: ["custom.serverworks.deploy.failed"] }, params: rules[0]!.params }];
    const twice = await loadWindow(both, now);
    expect(twice.events.filter((e) => e.id === failed!.id)).toHaveLength(1);
    await insert(Array.from({ length: 6 }, (_, i) => ({ kind: "custom.serverworks.operation.failed", occurredAt: at(30 + i) })));
    expect((await loadWindow(rules, now, { maxRowsPerKind: 5 })).truncated).toContain("custom.serverworks.*");
  });

  it("prefixPattern escapes LIKE wildcards", () => {
    expect(prefixPattern("custom.serverworks.")).toBe("custom.serverworks.%");
    expect(prefixPattern("a_b%c\\")).toBe("a\\_b\\%c\\\\%");
  });

  it("countryFirstSeen: first login from a country in 90 days, with an earlier baseline", async () => {
    const known = uniq("sub");
    const fresh = uniq("sub");
    const returning = uniq("sub");
    await insert([
      { kind: "auth.login.success", actorSub: known, country: "PL", occurredAt: ago(30 * DAY) },
      { kind: "auth.login.success", actorSub: known, country: "DE", occurredAt: ago(60) },
      { kind: "auth.login.success", actorSub: known, country: "PL", occurredAt: ago(50) },
      { kind: "auth.login.success", actorSub: fresh, country: "DE", occurredAt: ago(60) },
      { kind: "auth.login.success", actorSub: returning, country: "DE", occurredAt: ago(100 * DAY) },
      { kind: "auth.login.success", actorSub: returning, country: "PL", occurredAt: ago(20 * DAY) },
      { kind: "auth.login.success", actorSub: returning, country: "DE", occurredAt: ago(40) },
    ]);
    const { history } = await loadWindow(await effectiveRules(NOW), NOW);
    expect(history.countryFirstSeen(known, "DE", ago(60))).toBe(true);
    expect(history.countryFirstSeen(known, "PL", ago(50))).toBe(false);
    expect(history.countryFirstSeen(fresh, "DE", ago(60))).toBe(false); // no baseline
    expect(history.countryFirstSeen(returning, "DE", ago(40))).toBe(true); // last seen there 100 days ago
    expect(history.countryFirstSeen(uniq("nobody"), "DE", ago(40))).toBe(false);
  });

  it("exportMedian: median of the account's exports in 30 days before the window", async () => {
    const sub = uniq("sub");
    await insert([
      { kind: "data.export", actorSub: sub, attributes: { records: 100 }, occurredAt: ago(10 * DAY) },
      { kind: "data.export", actorSub: sub, attributes: { records: 200 }, occurredAt: ago(5 * DAY) },
      { kind: "data.export", actorSub: sub, attributes: { records: 900 }, occurredAt: ago(DAY) },
      { kind: "data.export", actorSub: sub, attributes: { records: 1 }, occurredAt: ago(40 * DAY) }, // too old
      { kind: "data.export", actorSub: sub, attributes: { records: 5000 }, occurredAt: ago(60) }, // in the window
    ]);
    const rules = await effectiveRules(NOW);
    const window = await loadWindow(rules, NOW);
    expect(window.history.exportMedian(sub)).toBe(200);
    expect(window.history.exportMedian(uniq("nobody"))).toBeNull();
    const finding = evaluateRule(rules.find((r) => r.def.id === "large-export")!, window).find((f) => f.groupKey === `account:${sub}`);
    expect(finding?.eventCount).toBe(1);
  });

  it("loads traffic rows of the window only", async () => {
    const minute = (m: number) => new Date(Date.UTC(2027, 1, 10, 12, m));
    // Unique per run: the fixed minutes are shared with earlier runs of this file.
    const ip = `2001:db8::${randomInt(0x1000, 0x10000).toString(16)}:${randomInt(0x1000, 0x10000).toString(16)}`;
    await db.insert(trafficMinutes).values([
      { sourceId, minute: minute(0), status2xx: 1 },
      { sourceId, minute: new Date("2027-02-10T11:56:00Z"), status2xx: 2 },
      { sourceId, minute: new Date("2027-02-10T11:55:00Z"), status2xx: 3 },
    ]);
    await db.insert(trafficTopIps).values([
      { sourceId, minute: minute(0), ip, requests: 10, errors4xx: 60 },
      { sourceId: otherSourceId, minute: new Date("2027-02-10T11:57:00Z"), ip, requests: 50, errors4xx: 40 },
      { sourceId, minute: new Date("2027-02-10T11:50:00Z"), ip, requests: 500, errors4xx: 500 },
    ]);
    const rules = await effectiveRules(NOW);
    const window = await loadWindow(rules, NOW);
    expect(window.traffic.filter((r) => r.sourceId === sourceId).map((r) => r.status2xx).sort()).toEqual([1, 2]);
    const scan = evaluateRule(rules.find((r) => r.def.id === "http-scan-ip")!, window).find((f) => f.groupKey === `ip:${ip}`);
    expect(scan?.eventCount).toBe(100);
  });

  it("reads tunnelIps / allowedIps; malformed values count as empty; allowed IPs suppress ip rules", async () => {
    await db.delete(settings).where(inArray(settings.key, ["tunnelIps", "allowedIps"]));
    await db.insert(settings).values([
      { key: "tunnelIps", value: { not: "a list" } },
      { key: "allowedIps", value: ["198.51.100.0/24"] },
    ]);
    expect(await loadRuleSettings()).toEqual({ tunnelIps: [], allowedIps: ["198.51.100.0/24"] });
    await insert(Array.from({ length: 20 }, (_, i) => ({ ip: "198.51.100.77", actorSub: `s${i % 3}`, occurredAt: ago(30 + i) })));
    const rules = await effectiveRules(NOW);
    const window = await loadWindow(rules, NOW);
    const findings = evaluateRule(rules.find((r) => r.def.id === "login-failures-ip")!, window);
    expect(findings.find((f) => f.groupKey === "ip:198.51.100.77")).toBeUndefined();
  });
});

describe("effectiveRules", () => {
  it("merges stored params over defaults, skips disabled rules, falls back to defaults on invalid params", async () => {
    await db.delete(ruleSettings);
    await db.insert(ruleSettings).values([
      { ruleId: "login-failures-account", enabled: true, params: { threshold: 3 } },
      { ruleId: "trap-paths", enabled: false, params: {} },
      { ruleId: "login-failures-ip", enabled: true, params: { threshold: -1 } },
    ]);
    const rules = await effectiveRules(NOW);
    const byId = new Map(rules.map((r) => [r.def.id, r.params]));
    expect(byId.get("login-failures-account")).toEqual({ threshold: 3, windowMinutes: 10 });
    expect(byId.has("trap-paths")).toBe(false);
    expect(byId.get("login-failures-ip")).toEqual(getRule("login-failures-ip")!.defaults);
    expect(rules).toHaveLength(15);
    await db.delete(ruleSettings).where(eq(ruleSettings.ruleId, "trap-paths"));
  });

  it("resolveParams reports the validation error", () => {
    const def = getRule("errors-5xx")!;
    expect(resolveParams(def, { minRequests: "many" }).error).toBeTruthy();
    expect(resolveParams(def, { minRequests: 50 })).toEqual({ params: { ...def.defaults, minRequests: 50 } });
  });
});
