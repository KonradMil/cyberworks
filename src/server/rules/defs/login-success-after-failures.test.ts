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
    const events = [...evs(5, { actorSub: "sub-1" }, 31 * 60 + 61), late];
    expect(run(rule, { events })).toEqual([]);
  });

  it("success without failures and accountless events → nothing", () => {
    expect(run(rule, { events: [success, ...evs(10)] })).toEqual([]);
  });
});
