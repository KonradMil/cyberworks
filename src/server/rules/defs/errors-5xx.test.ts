import { describe, expect, it } from "vitest";
import { expectWellFormed, minuteRow, run, SOURCE_B } from "./fixtures";
import { errors5xx as rule } from "./errors-5xx";

describe("errors-5xx", () => {
  it("exactly 5% → no finding (rule is > 5%)", () => {
    expect(run(rule, { traffic: [minuteRow({ status2xx: 190, status5xx: 10 })] })).toEqual([]);
  });

  it("over 5% with ≥ 100 requests → one finding keyed by source", () => {
    const traffic = [
      minuteRow({ status2xx: 90, status5xx: 4 }),
      minuteRow({ minute: new Date("2027-01-15T11:58:00Z"), status2xx: 0, status4xx: 4, status5xx: 2 }),
    ];
    const findings = run(rule, { traffic });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "source:00000000-0000-4000-8000-00000000000a", severity: "warning", eventCount: 6 });
    expect(findings[0]!.title).toContain("portal");
    expectWellFormed(findings);
  });

  it("below the 100-request minimum → no finding", () => {
    expect(run(rule, { traffic: [minuteRow({ status2xx: 50, status5xx: 49 })] })).toEqual([]);
  });

  it("sources are evaluated separately; rows older than the window ignored", () => {
    const traffic = [
      minuteRow({ status2xx: 95, status5xx: 0 }),
      minuteRow({ sourceId: SOURCE_B, status2xx: 0, status5xx: 50 }),
      minuteRow({ minute: new Date("2027-01-15T11:55:00Z"), status5xx: 100 }),
    ];
    expect(run(rule, { traffic })).toEqual([]);
  });
});
