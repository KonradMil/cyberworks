import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { ruleRuns } from "@/db/schema";
import { checkHealth } from "@/server/ops/health";
import { GET } from "./route";

afterAll(() => closeDb());

async function finishedRun(finishedAt: Date) {
  await db.insert(ruleRuns).values({ startedAt: finishedAt, finishedAt });
}

describe("GET /api/health", () => {
  it("200 with db and rules ok when the last rule run finished under 5 min ago", async () => {
    await finishedRun(new Date());
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ db: "ok", rules: "ok" });
  });

  it("rules fail (503) when the last finished run is 6 min old", async () => {
    const finishedAt = new Date();
    await finishedRun(finishedAt);
    const health = await checkHealth({ now: new Date(finishedAt.getTime() + 6 * 60_000) });
    expect(health).toEqual({ status: 503, body: { db: "ok", rules: "fail" } });
    const fresh = await checkHealth({ now: new Date(finishedAt.getTime() + 4 * 60_000) });
    expect(fresh).toEqual({ status: 200, body: { db: "ok", rules: "ok" } });
  });

  it("rules fail when no run has finished yet", async () => {
    const health = await checkHealth({ lastFinishedRun: async () => null });
    expect(health).toEqual({ status: 503, body: { db: "ok", rules: "fail" } });
  });

  it("db and rules fail when the database errors or hangs past the timeout", async () => {
    const failing = await checkHealth({
      lastFinishedRun: async () => {
        throw new Error("connection refused");
      },
    });
    expect(failing).toEqual({ status: 503, body: { db: "fail", rules: "fail" } });

    const started = Date.now();
    const hanging = await checkHealth({ timeoutMs: 50, lastFinishedRun: () => new Promise(() => {}) });
    expect(hanging).toEqual({ status: 503, body: { db: "fail", rules: "fail" } });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
