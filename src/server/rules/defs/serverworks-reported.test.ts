import { describe, expect, it } from "vitest";
import type { Finding } from "../types";
import { ago, ev, expectWellFormed, run as runRule, source, SOURCE_A, SOURCE_B } from "./fixtures";
import { serverworksReported as rule } from "./serverworks-reported";

// SOURCE_A is the ServerWorks source, SOURCE_B another app.
const SOURCES = [source({ id: SOURCE_A, name: "serverworks" }), source({ id: SOURCE_B, name: "bookworks" })];
const run = (r: typeof rule, data: Parameters<typeof runRule>[1] = {}): Finding[] => runRule(r, { sources: SOURCES, ...data });

const sw = (
  kind: string,
  severity: "info" | "notice" | "warning" | "critical",
  target: string | null = "shop.example.com",
  secondsAgo = 30,
  sourceId = SOURCE_A,
) => ev({ kind: `custom.serverworks.${kind}`, severity, target, occurredAt: ago(secondsAgo), sourceId });

describe("serverworks-reported", () => {
  it("info and notice events → no finding", () => {
    expect(run(rule, { events: [sw("deploy.succeeded", "info"), sw("team_key.added", "notice")] })).toEqual([]);
  });

  it("a warning event → one warning alert keyed by (kind, target)", () => {
    const findings = run(rule, { events: [sw("deploy.failed", "warning")] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      groupKey: "kind:custom.serverworks.deploy.failed|target:shop.example.com",
      severity: "warning",
      eventCount: 1,
      sourceIds: [SOURCE_A],
      title: "ServerWorks: deploy.failed (shop.example.com)",
    });
    expect(findings[0]!.reason).toContain("ostrzeżenie");
    expectWellFormed(findings);
  });

  it("takes the event's severity: a critical in the group makes the alert critical", () => {
    const findings = run(rule, {
      events: [sw("php.switch_failed", "warning", "web-1", 120), sw("php.switch_failed", "critical", "web-1", 60)],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "critical", eventCount: 2 });
    expect(findings[0]!.reason).toContain("krytyczny");
  });

  it("separate alerts per kind and per target; no target → keyed by kind", () => {
    const findings = run(rule, {
      events: [
        sw("deploy.failed", "warning", "a.example.com"),
        sw("deploy.failed", "warning", "b.example.com"),
        sw("server.unreachable", "warning", "a.example.com"),
        sw("upgrade.failed", "critical", null),
      ],
    });
    expect(findings.map((f) => f.groupKey).sort()).toEqual([
      "kind:custom.serverworks.deploy.failed|target:a.example.com",
      "kind:custom.serverworks.deploy.failed|target:b.example.com",
      "kind:custom.serverworks.server.unreachable|target:a.example.com",
      "kind:custom.serverworks.upgrade.failed",
    ]);
    expectWellFormed(findings);
  });

  it("the same events from any other source open no alert (only the source named serverworks counts)", () => {
    const foreign = [sw("deploy.site_down", "critical", "shop.example.com", 30, SOURCE_B), sw("upgrade.failed", "warning", null, 20, SOURCE_B)];
    expect(run(rule, { events: foreign })).toEqual([]);
    // No source named serverworks at all → nothing, even from SOURCE_A.
    expect(runRule(rule, { events: [sw("deploy.failed", "critical")] })).toEqual([]);
    // Mixed: only ServerWorks' own event counts.
    const findings = run(rule, { events: [...foreign, sw("deploy.site_down", "warning")] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "warning", eventCount: 1, sourceIds: [SOURCE_A] });
  });

  it("ignores other sources' custom kinds and known kinds, whatever their severity", () => {
    const events = [
      ev({ kind: "custom.serverworksx.deploy.failed", severity: "critical" }),
      ev({ kind: "custom.bookworks.payment.failed", severity: "critical" }),
      ev({ kind: "auth.login.failure", severity: "warning" }),
    ];
    expect(run(rule, { events })).toEqual([]);
  });

  it("keeps the title within 80 characters for long targets", () => {
    const findings = run(rule, { events: [sw("deploy.site_down", "critical", `${"x".repeat(120)}.example.com`)] });
    expect(findings[0]!.title.length).toBeLessThanOrEqual(80);
    expect(findings[0]!.title.endsWith("…")).toBe(true);
    expectWellFormed(findings);
  });
});
