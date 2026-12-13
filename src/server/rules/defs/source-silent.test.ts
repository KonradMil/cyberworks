import { describe, expect, it } from "vitest";
import { ago, expectWellFormed, NOW, run, source, SOURCE_A } from "./fixtures";
import { sourceSilent as rule } from "./source-silent";

describe("source-silent", () => {
  it("silent for exactly 3× the interval → no finding; longer → one finding keyed by source", () => {
    expect(run(rule, { sources: [source({ lastSeenAt: ago(180) })] })).toEqual([]);
    const findings = run(rule, { sources: [source({ lastSeenAt: ago(181) })] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: `source:${SOURCE_A}`, severity: "warning", sourceIds: [SOURCE_A], eventRefs: [] });
    expectWellFormed(findings);
  });

  it("uses each source's own expected interval", () => {
    expect(run(rule, { sources: [source({ expectedIntervalSeconds: 3600, lastSeenAt: ago(3 * 3600 - 1) })] })).toEqual([]);
  });

  it("skips disabled sources, never-seen sources and the internal watchworks source", () => {
    const sources = [
      source({ lastSeenAt: ago(9999), disabledAt: NOW }),
      source({ lastSeenAt: null }),
      source({ name: "watchworks", lastSeenAt: ago(9999) }),
    ];
    expect(run(rule, { sources })).toEqual([]);
  });
});
