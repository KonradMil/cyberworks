import { describe, expect, it } from "vitest";
import { evs, expectWellFormed, run } from "./fixtures";
import { loginFailuresIp as rule } from "./login-failures-ip";

function failures(n: number, accounts: number, ip = "203.0.113.7") {
  return Array.from({ length: n }, (_, i) => evs(1, { ip, actorSub: `sub-${i % accounts}` }, 10 + i)[0]!);
}

describe("login-failures-ip", () => {
  it("threshold − 1 failures → no finding", () => {
    expect(run(rule, { events: failures(19, 3) })).toEqual([]);
  });

  it("threshold failures over ≥ 2 accounts → one finding keyed by ip", () => {
    const findings = run(rule, { events: failures(20, 2) });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "warning", eventCount: 20 });
    expectWellFormed(findings);
  });

  it("one account only → no finding (that is login-failures-account)", () => {
    expect(run(rule, { events: failures(30, 1) })).toEqual([]);
  });

  it("allowed IP is ignored (plain and CIDR)", () => {
    expect(run(rule, { events: failures(20, 2), settings: { allowedIps: ["203.0.113.7"] } })).toEqual([]);
    expect(run(rule, { events: failures(20, 2), settings: { allowedIps: ["203.0.113.0/24"] } })).toEqual([]);
  });

  it("events without ip are skipped", () => {
    expect(run(rule, { events: evs(30, { ip: null, actorSub: "x" }) })).toEqual([]);
  });
});
