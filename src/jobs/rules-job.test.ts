import { randomUUID } from "node:crypto";
import { and, between, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { closeDb, db } from "@/db/client";
import { alertEvents, alerts, events, ruleRuns } from "@/db/schema";
import { t } from "@/i18n";
import { close, ENGINE_TRUNCATED_RULE_ID } from "@/server/alerts/service";
import { loginFailuresAccount } from "@/server/rules/defs/login-failures-account";
import type { AnyEffectiveRule } from "@/server/rules/registry";
import type { RuleDef } from "@/server/rules/types";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { runRules, runRulesJob, type NotifyEnqueue } from "./rules-job";

// Fixed instants far from other tests' data.
const T0 = new Date("2027-06-02T08:00:40Z");
const minute = (n: number) => new Date(T0.getTime() + n * 60_000);

let sourceId = "";

beforeAll(async () => {
  // The test database persists between runs: earlier runs' floods at these instants would count against the load cap.
  await db.delete(events).where(between(events.receivedAt, minute(-60), minute(120)));
  sourceId = (await createSource({ name: uniq("rules-job"), kind: "app", environment: "test" })).source.id;
});

afterAll(async () => {
  await db.delete(events).where(eq(events.sourceId, sourceId));
  await closeDb();
});

async function insertFailures(count: number, actorSub: string, receivedAt: Date) {
  const CHUNK = 4000;
  for (let done = 0; done < count; done += CHUNK) {
    const n = Math.min(CHUNK, count - done);
    await db.insert(events).values(
      Array.from({ length: n }, (_, i) => ({
        sourceId,
        id: randomUUID(),
        // Spread inside the minute so refs (newest first) are well defined.
        occurredAt: new Date(receivedAt.getTime() - ((done + i) % 50_000)),
        receivedAt,
        kind: "auth.login.failure",
        severity: "info" as const,
        actorSub,
        ip: "192.0.2.44",
      })),
    );
  }
}

function recorder() {
  const calls: { alertId: string }[] = [];
  const enqueue: NotifyEnqueue = async (alertId) => {
    calls.push({ alertId });
  };
  return { calls, enqueue };
}

const accountRule: AnyEffectiveRule = { def: loginFailuresAccount, params: loginFailuresAccount.defaults };

describe("runRules", () => {
  it("folds a 50 000-event flood over 3 runs into one alert whose count grows, notified once", async () => {
    const sub = uniq("flooded");
    const { calls, enqueue } = recorder();
    const counts: number[] = [];
    const sizes = [16_667, 16_667, 16_666];

    for (const [i, size] of sizes.entries()) {
      const now = minute(i + 1);
      await insertFailures(size, sub, new Date(now.getTime() - 20_000));
      // Cap above the flood so the window holds every event (truncation has its own test).
      const result = await runRules({ now, enqueue, rules: [accountRule], maxRowsPerKind: 100_000 });
      expect(result.errors).toEqual([]);
      const open = await db
        .select()
        .from(alerts)
        .where(and(eq(alerts.ruleId, loginFailuresAccount.id), eq(alerts.groupKey, `account:${sub}`)));
      expect(open).toHaveLength(1);
      counts.push(open[0]!.eventCount);
    }

    expect(counts).toEqual([16_667, 33_334, 50_000]);
    const [alert] = await db
      .select()
      .from(alerts)
      .where(and(eq(alerts.ruleId, loginFailuresAccount.id), eq(alerts.groupKey, `account:${sub}`)));
    expect(await db.select().from(alertEvents).where(eq(alertEvents.alertId, alert!.id))).toHaveLength(200);
    expect(calls.filter((c) => c.alertId === alert!.id)).toHaveLength(1);
  }, 120_000);

  it("reports an event kind cut off by the load cap as an engine-truncated alert", async () => {
    const sub = uniq("truncated");
    // The key is global (one per kind) and the test database persists between runs: start without an alert.
    await db
      .delete(alerts)
      .where(and(eq(alerts.ruleId, ENGINE_TRUNCATED_RULE_ID), eq(alerts.groupKey, "kind:auth.login.failure")));
    const now = minute(30);
    await insertFailures(30, sub, new Date(now.getTime() - 10_000));
    const { calls, enqueue } = recorder();
    const result = await runRules({ now, enqueue, rules: [accountRule], maxRowsPerKind: 20 });
    expect(result.errors).toEqual([]);

    const [alert] = await db
      .select()
      .from(alerts)
      .where(and(eq(alerts.ruleId, ENGINE_TRUNCATED_RULE_ID), eq(alerts.groupKey, "kind:auth.login.failure")));
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe("warning");
    expect(alert!.title).toBe(t.alerts.engineTruncated.title({ kind: "auth.login.failure" }));
    expect(calls.map((c) => c.alertId)).toContain(alert!.id);
  });

  it("keeps evaluating the other rules when one throws and records the error in rule_runs", async () => {
    const boom: RuleDef<Record<string, never>> = {
      id: uniq("boom"),
      severity: "warning",
      defaults: {},
      paramsSchema: z.object({}) as never,
      kinds: [],
      windowMinutes: () => 5,
      evaluate() {
        throw new Error("rule exploded");
      },
    };
    const okId = uniq("ok");
    const ok: RuleDef<Record<string, never>> = {
      ...boom,
      id: okId,
      evaluate: () => [
        { groupKey: "k", title: "OK", reason: "OK.", severity: "notice", eventRefs: [], eventCount: 1, sourceIds: [] },
      ],
    };
    const { calls, enqueue } = recorder();
    const result = await runRules({
      now: minute(40),
      enqueue,
      rules: [
        { def: boom, params: {} },
        { def: ok, params: {} },
      ],
    });

    expect(result.errors).toEqual([`${boom.id}: rule exploded`]);
    const [opened] = await db.select().from(alerts).where(eq(alerts.ruleId, okId));
    expect(opened).toBeDefined();
    expect(calls.map((c) => c.alertId)).toEqual([opened!.id]);

    const [run] = await db.select().from(ruleRuns).where(eq(ruleRuns.id, result.runId));
    expect(run!.finishedAt).not.toBeNull();
    expect(run!.error).toContain(boom.id);
    expect(run!.error).toContain("rule exploded");
    // A single failing rule does not make the run a failure, but it is named.
    expect(run!.succeeded).toBe(true);
    expect(run!.failedRules).toEqual([boom.id]);
  });

  it("records a run whose window could not load as finished but not succeeded", async () => {
    const broken: RuleDef<Record<string, never>> = {
      id: uniq("broken-window"),
      severity: "warning",
      defaults: {},
      paramsSchema: z.object({}) as never,
      kinds: ["auth.login.failure"],
      windowMinutes: () => {
        throw new Error("window exploded");
      },
      evaluate: () => [],
    };
    const { enqueue } = recorder();
    await expect(runRules({ now: minute(45), enqueue, rules: [{ def: broken, params: {} }] })).rejects.toThrow(
      "window exploded",
    );
    const [run] = await db.select().from(ruleRuns).orderBy(desc(ruleRuns.id)).limit(1);
    expect(run!.finishedAt).not.toBeNull();
    expect(run!.succeeded).toBe(false);
    expect(run!.error).toBe("window: window exploded");
  });

  it("caps rule_runs.error at 4 KiB", async () => {
    const rules: AnyEffectiveRule[] = Array.from({ length: 40 }, (_, i) => ({
      def: {
        id: `${uniq("loud")}-${i}`,
        severity: "warning",
        defaults: {},
        paramsSchema: z.object({}) as never,
        kinds: [],
        windowMinutes: () => 5,
        evaluate() {
          throw new Error("ż".repeat(200));
        },
      } satisfies RuleDef<Record<string, never>>,
      params: {},
    }));
    const { enqueue } = recorder();
    const result = await runRules({ now: minute(46), enqueue, rules });
    expect(result.errors).toHaveLength(40);
    const [run] = await db.select().from(ruleRuns).where(eq(ruleRuns.id, result.runId));
    expect(Buffer.byteLength(run!.error!, "utf8")).toBeLessThanOrEqual(4096);
    expect(run!.failedRules).toHaveLength(40);
    expect(run!.succeeded).toBe(true);
  });

  it("keeps applying and notifying after one finding or one enqueue fails, recording both in rule_runs", async () => {
    const id = uniq("partial");
    const finding = (groupKey: string, severity: string) => ({
      groupKey,
      title: "X",
      reason: "X.",
      // An invalid severity makes the alert insert fail in the database (a real per-finding error).
      severity: severity as "warning",
      eventRefs: [],
      eventCount: 1,
      sourceIds: [],
    });
    const def: RuleDef<Record<string, never>> = {
      id,
      severity: "warning",
      defaults: {},
      paramsSchema: z.object({}) as never,
      kinds: [],
      windowMinutes: () => 5,
      evaluate: () => [finding("a", "warning"), finding("bad", "bogus"), finding("c", "warning"), finding("d", "warning")],
    };
    const calls: string[] = [];
    let failed = false;
    const enqueue: NotifyEnqueue = async (alertId) => {
      if (!failed) {
        failed = true;
        throw new Error("queue unavailable");
      }
      calls.push(alertId);
    };
    const result = await runRules({ now: minute(60), enqueue, rules: [{ def, params: {} }] });

    const rows = await db.select().from(alerts).where(eq(alerts.ruleId, id));
    expect(rows.map((r) => r.groupKey).sort()).toEqual(["a", "c", "d"]);
    expect(result.opened).toHaveLength(3);
    // The first enqueue failed; the other two alerts were still notified.
    expect(calls).toEqual(result.opened.slice(1));

    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(new RegExp(`^${id}: bad: `));
    expect(result.errors[1]).toBe(`${id}: notify ${result.opened[0]}: queue unavailable`);
    const [run] = await db.select().from(ruleRuns).where(eq(ruleRuns.id, result.runId));
    expect(run!.error).toBe(result.errors.join("\n"));
    // The unapplied finding counts against the rule; a failed enqueue does not.
    expect(run!.failedRules).toEqual([id]);
  });

  it("enqueues a notification for an escalated alert and records a clean run", async () => {
    const id = uniq("escalating");
    let severity: "info" | "critical" = "info";
    const def: RuleDef<Record<string, never>> = {
      id,
      severity: "info",
      defaults: {},
      paramsSchema: z.object({}) as never,
      kinds: [],
      windowMinutes: () => 5,
      evaluate: () => [{ groupKey: "k", title: "X", reason: "X.", severity, eventRefs: [], eventCount: 1, sourceIds: [] }],
    };
    const { calls, enqueue } = recorder();
    const first = await runRules({ now: minute(50), enqueue, rules: [{ def, params: {} }] });
    severity = "critical";
    await runRules({ now: minute(51), enqueue, rules: [{ def, params: {} }] });
    await runRules({ now: minute(52), enqueue, rules: [{ def, params: {} }] });

    const [alert] = await db.select().from(alerts).where(eq(alerts.ruleId, id));
    expect(calls.map((c) => c.alertId)).toEqual([alert!.id, alert!.id]);
    const [run] = await db.select().from(ruleRuns).where(eq(ruleRuns.id, first.runId));
    expect(run!.error).toBeNull();
    expect(run!.finishedAt).not.toBeNull();
    expect(run!.succeeded).toBe(true);
    expect(run!.failedRules).toEqual([]);
  });

  it("closing an alert (\"it was me\") keeps it closed: the same events open and notify nothing, a new one does", async () => {
    const sub = uniq("it-was-me");
    await insertFailures(12, sub, minute(90));
    const { calls, enqueue } = recorder();
    const first = await runRules({ now: minute(91), enqueue, rules: [accountRule] });
    expect(first.opened).toHaveLength(1);
    await close(first.opened[0]!, "op-sub", "to byłem ja", minute(91.5));

    // The job, sweep included (the sweep also enqueues other tests' unnotified alerts – only this key counts).
    const again = await runRulesJob({ now: minute(92), enqueue, rules: [accountRule] });
    expect(again.opened).toEqual([]);
    const rows = await db.select().from(alerts).where(and(eq(alerts.ruleId, loginFailuresAccount.id), eq(alerts.groupKey, `account:${sub}`)));
    expect(rows.map((r) => r.state)).toEqual(["closed"]);
    expect(calls.map((c) => c.alertId).filter((id) => id === first.opened[0])).toEqual([first.opened[0]]);

    // A genuinely new failure after the close: a new alert, notified.
    await insertFailures(1, sub, minute(93));
    const fresh = await runRules({ now: minute(94), enqueue, rules: [accountRule] });
    expect(fresh.opened).toHaveLength(1);
    expect(fresh.opened[0]).not.toBe(first.opened[0]);
    expect(calls.at(-1)!.alertId).toBe(fresh.opened[0]);
  });

  it("runRulesJob ends with the sweep: an alert whose enqueue was lost is enqueued again on the next run", async () => {
    const id = uniq("lost");
    const def: RuleDef<Record<string, never>> = {
      id,
      severity: "warning",
      defaults: {},
      paramsSchema: z.object({}) as never,
      kinds: [],
      windowMinutes: () => 5,
      evaluate: () => [
        { groupKey: "k", title: "X", reason: "X.", severity: "warning", eventRefs: [], eventCount: 1, sourceIds: [] },
      ],
    };
    // Run 1: the enqueue fails (queue down) – recorded, the alert stays unnotified.
    const lost = await runRulesJob({
      now: minute(80),
      enqueue: async () => {
        throw new Error("queue down");
      },
      rules: [{ def, params: {} }],
    });
    const [alert] = await db.select().from(alerts).where(eq(alerts.ruleId, id));
    expect(lost.errors.some((e) => e.includes("queue down"))).toBe(true);

    // Run 2: the finding no longer opens or escalates anything, but the sweep enqueues the alert.
    const { calls, enqueue } = recorder();
    const result = await runRulesJob({ now: minute(81), enqueue, rules: [] });
    expect(result.opened).toEqual([]);
    expect(calls.map((c) => c.alertId)).toContain(alert!.id);

    // Once notified, the sweep leaves it alone.
    await db.update(alerts).set({ notifiedSeverity: "warning" }).where(eq(alerts.id, alert!.id));
    const after = recorder();
    await runRulesJob({ now: minute(82), enqueue: after.enqueue, rules: [] });
    expect(after.calls.map((c) => c.alertId)).not.toContain(alert!.id);
  });
});
