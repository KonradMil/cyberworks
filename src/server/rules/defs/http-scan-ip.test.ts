import { describe, expect, it } from "vitest";
import { expectWellFormed, run, SOURCE_B, topIpRow } from "./fixtures";
import { httpScanIp as rule } from "./http-scan-ip";

const minute = (m: number) => new Date(Date.UTC(2027, 0, 15, 12, m));

describe("http-scan-ip", () => {
  it("threshold − 1 errors in 5 min → no finding", () => {
    const topIps = [topIpRow({ minute: minute(0), errors4xx: 50 }), topIpRow({ minute: new Date("2027-01-15T11:57:00Z"), errors4xx: 49 })];
    expect(run(rule, { topIps })).toEqual([]);
  });

  it("threshold errors across minutes and sources → one finding keyed by ip", () => {
    const topIps = [
      topIpRow({ minute: minute(0), errors4xx: 50 }),
      topIpRow({ minute: new Date("2027-01-15T11:56:00Z"), errors4xx: 30, sourceId: SOURCE_B }),
      topIpRow({ minute: new Date("2027-01-15T11:58:00Z"), errors4xx: 20 }),
    ];
    const findings = run(rule, { topIps });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "warning", eventCount: 100, eventRefs: [] });
    expect(findings[0]!.sourceIds).toHaveLength(2);
    expectWellFormed(findings);
  });

  it("rows older than the 5-minute window do not count", () => {
    const topIps = [topIpRow({ minute: minute(0), errors4xx: 99 }), topIpRow({ minute: new Date("2027-01-15T11:55:00Z"), errors4xx: 50 })];
    expect(run(rule, { topIps })).toEqual([]);
  });

  it("allowed IP is ignored", () => {
    expect(run(rule, { topIps: [topIpRow({ errors4xx: 500 })], settings: { allowedIps: ["203.0.113.0/24"] } })).toEqual([]);
  });
});
