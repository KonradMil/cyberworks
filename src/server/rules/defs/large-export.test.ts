import { describe, expect, it } from "vitest";
import type { HistoryReader } from "../types";
import { ev, expectWellFormed, noHistory, run } from "./fixtures";
import { largeExport as rule } from "./large-export";

const exportOf = (records: number, overrides = {}) => ev({ kind: "data.export", actorSub: "sub-1", attributes: { records }, ...overrides });
const median100: HistoryReader = { ...noHistory, exportMedian: (actor) => (actor === "sub-1" ? 100 : null) };

describe("large-export", () => {
  it("3× the median exactly → no finding; more → one finding keyed by account", () => {
    expect(run(rule, { events: [exportOf(300)], history: median100 })).toEqual([]);
    const findings = run(rule, { events: [exportOf(301)], history: median100 });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "account:sub-1", severity: "warning", eventCount: 1 });
    expect(findings[0]!.reason).toContain("100");
    expectWellFormed(findings);
  });

  it("10 000 records → no finding without history; 10 001 → finding", () => {
    expect(run(rule, { events: [exportOf(10_000)] })).toEqual([]);
    expect(run(rule, { events: [exportOf(10_001)] })).toHaveLength(1);
  });

  it("keys by actorKey; exports without an account or records are skipped", () => {
    const key = "b".repeat(64);
    expect(run(rule, { events: [exportOf(20_000, { actorSub: null, actorKey: key })] })[0]!.groupKey).toBe(`account:${key}`);
    expect(run(rule, { events: [exportOf(20_000, { actorSub: null }), ev({ kind: "data.export", actorSub: "x" })] })).toEqual([]);
  });

  it("never fires below minRecords (default 100), however small the median", () => {
    const median10: HistoryReader = { ...noHistory, exportMedian: () => 10 };
    expect(rule.defaults.minRecords).toBe(100);
    expect(run(rule, { events: [exportOf(99)], history: median10 })).toEqual([]);
    expect(run(rule, { events: [exportOf(100)], history: median10 })).toHaveLength(1);
    expect(run(rule, { events: [exportOf(400)], history: median10 }, { minRecords: 500 })).toEqual([]);
  });

  it("declares a 30-day look-back for the median", () => {
    expect(rule.needs?.(rule.defaults).exportLookbackDays).toBe(30);
  });
});
