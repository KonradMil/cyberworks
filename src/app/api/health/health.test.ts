import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { alerts, mutes, recipients, ruleRuns } from "@/db/schema";
import {
  checkHealth,
  lastSucceededRuleRun,
  loadHealthState,
  persistentlyFailingRules,
  type HealthState,
} from "@/server/ops/health";
import { hasEmailRecipient, staleUnnotifiedAlerts } from "@/server/ops/notify-state";
import { uniq } from "@/test/db";
import { GET } from "./route";

const runIds: number[] = [];
const alertIds: string[] = [];

afterAll(async () => {
  if (runIds.length > 0) await db.delete(ruleRuns).where(inArray(ruleRuns.id, runIds));
  if (alertIds.length > 0) await db.delete(alerts).where(inArray(alerts.id, alertIds));
  await closeDb();
});

async function run(finishedAt: Date, over: Partial<typeof ruleRuns.$inferInsert> = {}) {
  const [row] = await db
    .insert(ruleRuns)
    .values({ startedAt: finishedAt, finishedAt, succeeded: true, ...over })
    .returning({ id: ruleRuns.id });
  runIds.push(row!.id);
}

const healthy: HealthState = {
  lastSucceededRunAt: new Date(),
  persistentlyFailingRules: [],
  notify: { staleAlertIds: [], noEmailRecipient: false },
};
const at = (state: Partial<HealthState>) => async () => ({ ...healthy, ...state });

describe("GET /api/health", () => {
  it("answers no-store JSON with the status checkHealth reports", async () => {
    const res = await GET();
    const body = await res.json();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(body).sort()).toEqual(["db", "notify", "rules"]);
    expect(res.status).toBe(body.db === "ok" && body.rules === "ok" && body.notify === "ok" ? 200 : 503);
  });
});

describe("checkHealth", () => {
  it("200 with every part ok when a run succeeded under 5 min ago and notification works", async () => {
    expect(await checkHealth({ load: at({}) })).toEqual({ status: 200, body: { db: "ok", rules: "ok", notify: "ok" } });
  });

  it("rules fail (503) when the last succeeded run is 6 min old, or none has succeeded yet", async () => {
    const finishedAt = new Date();
    const old = await checkHealth({ now: new Date(finishedAt.getTime() + 6 * 60_000), load: at({ lastSucceededRunAt: finishedAt }) });
    expect(old).toEqual({ status: 503, body: { db: "ok", rules: "fail", notify: "ok" } });
    const fresh = await checkHealth({ now: new Date(finishedAt.getTime() + 4 * 60_000), load: at({ lastSucceededRunAt: finishedAt }) });
    expect(fresh.status).toBe(200);
    expect((await checkHealth({ load: at({ lastSucceededRunAt: null }) })).body.rules).toBe("fail");
  });

  it("rules fail when one rule has failed in every recent run", async () => {
    const health = await checkHealth({ load: at({ persistentlyFailingRules: ["login-failures-ip"] }) });
    expect(health).toEqual({ status: 503, body: { db: "ok", rules: "fail", notify: "ok" } });
  });

  it("notify fails when an alert waits too long or nobody gets e-mails", async () => {
    const stale = await checkHealth({ load: at({ notify: { staleAlertIds: ["a"], noEmailRecipient: false } }) });
    expect(stale).toEqual({ status: 503, body: { db: "ok", rules: "ok", notify: "fail" } });
    const nobody = await checkHealth({ load: at({ notify: { staleAlertIds: [], noEmailRecipient: true } }) });
    expect(nobody).toEqual({ status: 503, body: { db: "ok", rules: "ok", notify: "fail" } });
  });

  it("every part fails when the database errors or hangs past the timeout", async () => {
    const down = { status: 503, body: { db: "fail", rules: "fail", notify: "fail" } };
    const failing = await checkHealth({
      load: async () => {
        throw new Error("connection refused");
      },
    });
    expect(failing).toEqual(down);

    const started = Date.now();
    const hanging = await checkHealth({ timeoutMs: 50, load: () => new Promise(() => {}) });
    expect(hanging).toEqual(down);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("health state from the database", () => {
  it("503 when the last run finished 1 min ago with a window error (nothing was evaluated)", async () => {
    // Far from other tests' rows: the newest succeeded run is older than this instant by years.
    const now = new Date("2032-03-01T12:00:00Z");
    await run(new Date(now.getTime() - 10 * 60_000), { succeeded: true });
    await run(new Date(now.getTime() - 60_000), { succeeded: false, error: "window: connection reset" });
    // The succeeded run 10 min ago is the newest that counts – too old.
    expect(await lastSucceededRuleRun()).toEqual(new Date(now.getTime() - 10 * 60_000));
    const health = await checkHealth({ now });
    expect(health.status).toBe(503);
    expect(health.body.rules).toBe("fail");
  });

  it("a succeeded run 1 min ago is fresh even if single rules failed in it", async () => {
    const now = new Date("2032-04-01T12:00:00Z");
    await run(new Date(now.getTime() - 60_000), { failedRules: ["x"], error: "x: boom" });
    const state = await loadHealthState(now);
    expect(state.lastSucceededRunAt).toEqual(new Date(now.getTime() - 60_000));
    // Only one run in the last 10 minutes and `x` failed in it.
    expect(state.persistentlyFailingRules).toEqual(["x"]);
  });

  it("names a rule only when it failed in every run of the last 10 minutes", async () => {
    const now = new Date("2032-05-01T12:00:00Z");
    const minute = (n: number) => new Date(now.getTime() + n * 60_000);
    await run(minute(-12), { failedRules: ["old"] }); // outside the window
    await run(minute(-8), { failedRules: ["a", "b"] });
    await run(minute(-5), { failedRules: ["a"] });
    await run(minute(-1), { failedRules: ["a", "c"] });
    expect(await persistentlyFailingRules(now)).toEqual(["a"]);
    await run(minute(0), { failedRules: [] });
    expect(await persistentlyFailingRules(new Date(now.getTime() + 1000))).toEqual([]);
  });

  it("lists an open alert left unnotified for more than 15 minutes; not once notified, closed or muted", async () => {
    const now = new Date("2032-06-01T12:00:00Z");
    const insert = async (minutesAgo: number, over: Partial<typeof alerts.$inferInsert> = {}) => {
      const since = new Date(now.getTime() - minutesAgo * 60_000);
      const [row] = await db
        .insert(alerts)
        .values({
          ruleId: uniq("stale"),
          groupKey: "k",
          severity: "warning",
          title: "X",
          reason: "X.",
          firstSeenAt: since,
          lastSeenAt: since,
          notifyPendingSince: since,
          ...over,
        })
        .returning({ id: alerts.id, ruleId: alerts.ruleId });
      alertIds.push(row!.id);
      return row!;
    };
    const stale = await insert(16);
    const young = await insert(10);
    const notified = await insert(20, { notifiedSeverity: "warning" });
    const escalated = await insert(20, { severity: "critical", notifiedSeverity: "warning" });
    const closed = await insert(20, { state: "closed" });
    const muted = await insert(20);
    await db.insert(mutes).values({ ruleId: muted.ruleId, groupKey: "k", reason: "test", createdBy: "t" });

    const ids = await staleUnnotifiedAlerts(now);
    expect(ids).toContain(stale.id);
    expect(ids).toContain(escalated.id);
    for (const other of [young, notified, closed, muted]) expect(ids).not.toContain(other.id);
    await db.delete(mutes).where(eq(mutes.ruleId, muted.ruleId));
  });

  it("knows whether any recipient gets every alert by e-mail", async () => {
    const name = uniq("recipient");
    const [r] = await db.insert(recipients).values({ name, email: null, emailAll: true }).returning({ id: recipients.id });
    try {
      const before = await hasEmailRecipient();
      await db.update(recipients).set({ email: "ops@example.test" }).where(eq(recipients.id, r!.id));
      expect(await hasEmailRecipient()).toBe(true);
      await db.update(recipients).set({ emailAll: false }).where(eq(recipients.id, r!.id));
      expect(await hasEmailRecipient()).toBe(before);
    } finally {
      await db.delete(recipients).where(eq(recipients.id, r!.id));
    }
  });
});
