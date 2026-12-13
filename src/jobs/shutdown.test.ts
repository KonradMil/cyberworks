import { afterAll, describe, expect, it } from "vitest";
import { BossStoppedError, getBoss, stopBoss } from "./boss";
import { createShutdown } from "./shutdown";

const never = () => new Promise<void>(() => {});

function harness(over: Partial<Parameters<typeof createShutdown>[0]> = {}) {
  const exits: number[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const handler = createShutdown({
    stopBoss: async () => {},
    exit: (c) => void exits.push(c),
    log: () => {},
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    ...over,
  });
  return { handler, exits, timers };
}

describe("worker shutdown (unit)", () => {
  it("stops pg-boss with the grace period, closes resources, exits 0", async () => {
    const calls: string[] = [];
    const h = harness({ stopBoss: async (g) => void calls.push(`stop:${g}`), closeResources: async () => void calls.push("close"), graceMs: 1234 });
    await h.handler("SIGTERM");
    expect(calls).toEqual(["stop:1234", "close"]);
    expect(h.exits).toEqual([0]);
  });

  it("a hanging stop is cut by the hard deadline (exit 1); a second signal exits at once", async () => {
    const h = harness({ stopBoss: never, hardMs: 8000 });
    void h.handler("SIGINT");
    await Promise.resolve();
    expect(h.exits).toEqual([]);
    expect(h.timers.map((t) => t.ms)).toEqual([8000]);
    h.timers[0]!.fn();
    expect(h.exits).toEqual([1]);

    let t = 0;
    const h2 = harness({ stopBoss: never, now: () => t });
    void h2.handler("SIGINT");
    t = 100; // the duplicate delivery of the same Ctrl-C (tsx relay) is ignored
    await h2.handler("SIGINT");
    expect(h2.exits).toEqual([]);
    t = 2000;
    await h2.handler("SIGINT");
    expect(h2.exits).toEqual([130]);
  });

  it("an error while stopping exits 1 (never hangs)", async () => {
    const h = harness({ stopBoss: async () => Promise.reject(new Error("db down")) });
    await h.handler("SIGTERM");
    expect(h.exits).toEqual([1]);
  });
});

describe("stopBoss against a real pg-boss (integration)", () => {
  afterAll(() => stopBoss({ graceMs: 1000 }));

  it("returns within the grace period although a handler never finishes; no new instance afterwards", async () => {
    const boss = await getBoss();
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    await boss.createQueue("test.stuck");
    await boss.work("test.stuck", { pollingIntervalSeconds: 0.5 }, async () => {
      started();
      await never();
    });
    await boss.send("test.stuck", {});
    await running;
    const t = Date.now();
    await stopBoss({ graceMs: 1000 });
    const took = Date.now() - t;
    expect(took).toBeLessThan(5000);
    await expect(getBoss()).rejects.toBeInstanceOf(BossStoppedError);
  }, 30_000);
});
