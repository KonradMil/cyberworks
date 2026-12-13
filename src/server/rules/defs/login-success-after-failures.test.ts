import { describe, expect, it } from "vitest";
import { ago, ev, evs, expectWellFormed, run } from "./fixtures";
import { loginSuccessAfterFailures as rule } from "./login-success-after-failures";

describe("login-success-after-failures", () => {
  const success = ev({ kind: "auth.login.success", actorSub: "sub-1", occurredAt: ago(10) });

  it("threshold − 1 earlier failures → no finding", () => {
    expect(run(rule, { events: [...evs(4, { actorSub: "sub-1" }, 60), success] })).toEqual([]);
  });

  it("threshold failures before the success → one critical finding keyed by account", () => {
    const findings = run(rule, { events: [...evs(5, { actorSub: "sub-1" }, 60), success] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "account:sub-1", severity: "critical", eventCount: 6 });
    expect(findings[0]!.eventRefs[0]!.eventId).toBe(success.id);
    expectWellFormed(findings);
  });

  it("failures after the success or on another account do not count", () => {
    const events = [...evs(3, { actorSub: "sub-1" }, 60), success, ...evs(5, { actorSub: "sub-1" }, 1), ...evs(5, { actorSub: "sub-2" }, 60)];
    expect(run(rule, { events })).toEqual([]);
  });

  it("failures more than 30 min before the success do not count", () => {
    const late = ev({ kind: "auth.login.success", actorSub: "sub-1", occurredAt: ago(60) });
    const events = [...evs(5, { actorSub: "sub-1" }, 31 * 60 + 1), late];
    expect(run(rule, { events })).toEqual([]);
  });

  it("loads 2 extra minutes: failures exactly 30 min before a success 1 min ago still count (R11)", () => {
    const late = ev({ kind: "auth.login.success", actorSub: "sub-1", occurredAt: ago(60) });
    const failures = Array.from({ length: 5 }, () => ev({ actorSub: "sub-1", occurredAt: ago(31 * 60) }));
    expect(rule.windowMinutes(rule.defaults)).toBe(32);
    expect(run(rule, { events: [...failures, late] })).toHaveLength(1);
  });

  it("links failures keyed only by actor.key to a success carrying sub and the same key (R10)", () => {
    const KEY = "c".repeat(64);
    const failures = evs(5, { actorKey: KEY }, 60);
    const linked = ev({ kind: "auth.login.success", actorSub: "sub-9", actorKey: KEY, occurredAt: ago(10) });
    const findings = run(rule, { events: [...failures, linked] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "account:sub-9", eventCount: 6 });
    const other = ev({ kind: "auth.login.success", actorSub: "sub-9", actorKey: "d".repeat(64), occurredAt: ago(10) });
    expect(run(rule, { events: [...failures, other] })).toEqual([]);
  });

  it("success without failures and accountless events → nothing", () => {
    expect(run(rule, { events: [success, ...evs(10)] })).toEqual([]);
  });
});
