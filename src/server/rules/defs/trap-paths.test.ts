import { describe, expect, it } from "vitest";
import { ev, expectWellFormed, run } from "./fixtures";
import { trapPaths as rule } from "./trap-paths";

const trap = (target: string, ip = "203.0.113.7") => ev({ kind: "http.suspicious_path", target, ip });
const PATHS = ["/.env", "/.git/config", "/wp-admin/", "/phpmyadmin/", "/server-status"];

describe("trap-paths", () => {
  it("threshold − 1 distinct paths (repeats do not count) → no finding", () => {
    expect(run(rule, { events: [...PATHS.slice(0, 4).map((p) => trap(p)), trap("/.env"), trap("/.env")] })).toEqual([]);
  });

  it("threshold distinct paths from one ip → one finding keyed by ip", () => {
    const findings = run(rule, { events: PATHS.map((p) => trap(p)) });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "warning", eventCount: 5 });
    expectWellFormed(findings);
  });

  it("paths spread over different ips do not add up", () => {
    expect(run(rule, { events: PATHS.map((p, i) => trap(p, `203.0.113.${i + 1}`)) })).toEqual([]);
  });

  it("allowed IP is ignored", () => {
    expect(run(rule, { events: PATHS.map((p) => trap(p)), settings: { allowedIps: ["203.0.113.7"] } })).toEqual([]);
  });
});
