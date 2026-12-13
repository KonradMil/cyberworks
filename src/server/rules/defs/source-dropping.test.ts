import { describe, expect, it } from "vitest";
import { ev, expectWellFormed, run, SOURCE_A } from "./fixtures";
import { sourceDropping as rule } from "./source-dropping";

const dropped = (n: number) => ev({ kind: "custom.source.dropped", ip: null, attributes: { dropped: n, version: "1" } });

describe("source-dropping", () => {
  it("no dropped events → no finding", () => {
    expect(run(rule, { events: [] })).toEqual([]);
  });

  it("any dropped event → one info finding keyed by source with the summed count", () => {
    const findings = run(rule, { events: [dropped(3), dropped(4)] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: `source:${SOURCE_A}`, severity: "info", eventCount: 2 });
    expect(findings[0]!.reason).toContain("7");
    expectWellFormed(findings);
  });
});
