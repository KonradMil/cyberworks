import { describe, expect, it } from "vitest";
import { ago, ev, expectWellFormed, run, SOURCE_A, SOURCE_B } from "./fixtures";
import { crowdsecMultiServer as rule } from "./crowdsec-multi-server";

const decision = (sourceId: string, ip = "203.0.113.7", secondsAgo = 60, origin = "crowdsec") =>
  ev({ kind: "crowdsec.decision", sourceId, ip, occurredAt: ago(secondsAgo), attributes: { scenario: "ssh-bf", duration: "4h", origin } });

describe("crowdsec-multi-server", () => {
  it("one server (even repeatedly) → no finding", () => {
    expect(run(rule, { events: [decision(SOURCE_A), decision(SOURCE_A)] })).toEqual([]);
  });

  it("same ip on 2 servers within 24 h → one info finding keyed by ip", () => {
    const findings = run(rule, { events: [decision(SOURCE_A, undefined, 23 * 3600), decision(SOURCE_B)] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "info", eventCount: 2 });
    expect(findings[0]!.sourceIds.sort()).toEqual([SOURCE_A, SOURCE_B].sort());
    expectWellFormed(findings);
  });

  it("decision older than 24 h does not count; allowed IP is ignored", () => {
    expect(run(rule, { events: [decision(SOURCE_A, undefined, 25 * 3600), decision(SOURCE_B)] })).toEqual([]);
    expect(run(rule, { events: [decision(SOURCE_A), decision(SOURCE_B)], settings: { allowedIps: ["203.0.113.7"] } })).toEqual([]);
  });

  it("community-blocklist decisions (origin CAPI / lists) are ignored; only local detections count (R12)", () => {
    expect(run(rule, { events: [decision(SOURCE_A, undefined, 60, "CAPI"), decision(SOURCE_B, undefined, 60, "CAPI")] })).toEqual([]);
    expect(run(rule, { events: [decision(SOURCE_A, undefined, 60, "lists"), decision(SOURCE_B)] })).toEqual([]);
    const noOrigin = { ...decision(SOURCE_A), attributes: {} };
    expect(run(rule, { events: [noOrigin, decision(SOURCE_B)] })).toEqual([]);
  });
});
