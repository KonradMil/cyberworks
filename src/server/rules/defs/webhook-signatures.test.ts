import { describe, expect, it } from "vitest";
import { evs, expectWellFormed, run, SOURCE_A, SOURCE_B } from "./fixtures";
import { webhookSignatures as rule } from "./webhook-signatures";

const bad = (n: number, sourceId = SOURCE_A) => evs(n, { kind: "webhook.signature.invalid", sourceId });

describe("webhook-signatures", () => {
  it("threshold − 1 → no finding", () => {
    expect(run(rule, { events: [...bad(2), ...bad(2, SOURCE_B)] })).toEqual([]);
  });

  it("threshold on one source → one finding keyed by source", () => {
    const findings = run(rule, { events: bad(3) });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: `source:${SOURCE_A}`, severity: "warning", eventCount: 3, sourceIds: [SOURCE_A] });
    expectWellFormed(findings);
  });
});
