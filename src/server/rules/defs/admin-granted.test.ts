import { describe, expect, it } from "vitest";
import { ev, expectWellFormed, run } from "./fixtures";
import { adminGranted as rule } from "./admin-granted";

function granted(at: string, overrides = {}) {
  const occurredAt = new Date(at);
  return { now: new Date(occurredAt.getTime() + 60_000), events: [ev({ kind: "auth.admin.granted", occurredAt, actorSub: "actor-1", target: "sub-new", ...overrides })] };
}

describe("admin-granted (Review Focus 5: Europe/Warsaw local time across DST)", () => {
  it("06:30 Warsaw on 2027-03-28, right after the DST start (04:30Z) → critical", () => {
    const findings = run(rule, granted("2027-03-28T04:30:00Z"));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "critical", groupKey: "account:sub-new" });
    expect(findings[0]!.reason).toContain("06:30");
    expectWellFormed(findings);
  });

  it("12:00 Warsaw on 2027-03-28 (10:00Z) → info", () => {
    const [finding] = run(rule, granted("2027-03-28T10:00:00Z"));
    expect(finding).toMatchObject({ severity: "info", groupKey: "account:sub-new" });
    expect(finding!.reason).toContain("12:00");
  });

  it("07:30 Warsaw in summer is 05:30Z → info; the same 05:30Z in winter is 06:30 Warsaw → critical", () => {
    expect(run(rule, granted("2027-03-28T05:30:00Z"))[0]!.severity).toBe("info");
    expect(run(rule, granted("2027-03-27T05:30:00Z"))[0]!.severity).toBe("critical");
  });

  it("after the DST end on 2027-10-31: 06:30Z is 07:30 Warsaw → info, 20:30Z is 21:30 → critical", () => {
    expect(run(rule, granted("2027-10-31T06:30:00Z"))[0]!.severity).toBe("info");
    expect(run(rule, granted("2027-10-31T20:30:00Z"))[0]!.severity).toBe("critical");
  });

  it("boundaries: 07:00 is inside, 21:00 is outside (summer)", () => {
    expect(run(rule, granted("2027-06-01T05:00:00Z"))[0]!.severity).toBe("info");
    expect(run(rule, granted("2027-06-01T18:59:00Z"))[0]!.severity).toBe("info");
    expect(run(rule, granted("2027-06-01T19:00:00Z"))[0]!.severity).toBe("critical");
  });

  it("keys by the actor when the event has no target", () => {
    expect(run(rule, granted("2027-06-01T10:00:00Z", { target: null }))[0]!.groupKey).toBe("account:actor-1");
  });

  it("no granted events → nothing; other kinds are ignored", () => {
    expect(run(rule, granted("2027-06-01T10:00:00Z", { kind: "auth.role.changed" }))).toEqual([]);
  });
});
