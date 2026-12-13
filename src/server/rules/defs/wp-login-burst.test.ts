import { describe, expect, it } from "vitest";
import { evs, expectWellFormed, run } from "./fixtures";
import { wpLoginBurst as rule } from "./wp-login-burst";

const post = (n: number, target = "/wp-login.php", method = "POST") =>
  evs(n, { kind: "http.suspicious_path", target, attributes: { method } });

describe("wp-login-burst", () => {
  it("threshold − 1 POSTs → no finding", () => {
    expect(run(rule, { events: [...post(20), ...post(9, "/xmlrpc.php")] })).toEqual([]);
  });

  it("threshold POSTs on /wp-login.php and /xmlrpc.php from one ip → one finding keyed by ip", () => {
    const findings = run(rule, { events: [...post(20), ...post(10, "/xmlrpc.php?rsd")] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "warning", eventCount: 30 });
    expectWellFormed(findings);
  });

  it("GETs and other paths do not count; method is case-insensitive", () => {
    expect(run(rule, { events: [...post(29), ...post(10, "/wp-login.php", "GET"), ...post(10, "/.env")] })).toEqual([]);
    expect(run(rule, { events: post(30, "/WP-LOGIN.PHP", "post") })).toHaveLength(1);
  });

  it("allowed IP is ignored", () => {
    expect(run(rule, { events: post(40), settings: { allowedIps: ["203.0.113.7"] } })).toEqual([]);
  });
});
