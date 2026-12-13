import { describe, expect, it } from "vitest";
import { ago, ev, evs, expectWellFormed, run, SOURCE_B } from "./fixtures";
import { loginFailuresAccount as rule } from "./login-failures-account";

const KEY = "a".repeat(64);

describe("login-failures-account", () => {
  it("threshold − 1 failures → no finding", () => {
    expect(run(rule, { events: evs(9, { actorSub: "sub-1" }) })).toEqual([]);
  });

  it("threshold failures on one account → one finding keyed by sub", () => {
    const events = [...evs(5, { actorSub: "sub-1" }), ...evs(5, { actorSub: "sub-1", sourceId: SOURCE_B, ip: "198.51.100.1" })];
    const findings = run(rule, { events });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "account:sub-1", severity: "warning", eventCount: 10 });
    expect(findings[0]!.eventRefs).toHaveLength(10);
    expect(findings[0]!.sourceIds.sort()).toEqual([events[0]!.sourceId, SOURCE_B].sort());
    expectWellFormed(findings);
  });

  it("keys by actorKey when there is no sub; events without any account are skipped", () => {
    const findings = run(rule, { events: [...evs(10, { actorKey: KEY }), ...evs(20)] });
    expect(findings.map((f) => f.groupKey)).toEqual([`account:${KEY}`]);
  });

  it("ignores failures older than the window and other kinds", () => {
    const events = [
      ...evs(9, { actorSub: "sub-1" }),
      ev({ actorSub: "sub-1", occurredAt: ago(11 * 60) }),
      ev({ actorSub: "sub-1", kind: "auth.login.success" }),
    ];
    expect(run(rule, { events })).toEqual([]);
  });

  it("caps eventRefs at 200, most recent first", () => {
    const events = evs(250, { actorSub: "sub-1" }, 1);
    const [finding] = run(rule, { events });
    expect(finding!.eventCount).toBe(250);
    expect(finding!.eventRefs).toHaveLength(200);
    expect(finding!.eventRefs[0]!.eventId).toBe(events[0]!.id);
  });

  it("threshold can be overridden", () => {
    expect(run(rule, { events: evs(3, { actorSub: "sub-1" }) }, { threshold: 3 })).toHaveLength(1);
  });

  it("counts by arrival time: old occurredAt but receivedAt in the window counts; arrived earlier does not (R9)", () => {
    const buffered = evs(10, { actorSub: "sub-1" }, 2 * 3600).map((e) => ({ ...e, receivedAt: ago(60) }));
    expect(run(rule, { events: buffered })[0]).toMatchObject({ groupKey: "account:sub-1", eventCount: 10 });
    const arrivedEarlier = evs(10, { actorSub: "sub-1" }).map((e) => ({ ...e, receivedAt: ago(11 * 60) }));
    expect(run(rule, { events: arrivedEarlier })).toEqual([]);
  });
});
