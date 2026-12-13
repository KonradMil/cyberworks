import { describe, expect, it } from "vitest";
import { ago, ev, expectWellFormed, run } from "./fixtures";
import { sshAdminOutsideTunnel as rule } from "./ssh-admin-outside-tunnel";

const login = (ip: string | null) => ev({ kind: "ssh.login.success", ip, actorName: "konrad" });
const tunnel = { tunnelIps: ["10.8.0.1", "192.0.2.0/28"] };

describe("ssh-admin-outside-tunnel", () => {
  it("login from the tunnel → no finding", () => {
    expect(run(rule, { events: [login("10.8.0.1"), login("192.0.2.5")], settings: tunnel })).toEqual([]);
  });

  it("one login from outside the tunnel → one critical finding keyed by ip", () => {
    const findings = run(rule, { events: [login("203.0.113.7")], settings: tunnel });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "critical", eventCount: 1 });
    expect(findings[0]!.reason).toContain("konrad");
    expectWellFormed(findings);
  });

  it("disabled while tunnelIps is empty", () => {
    expect(run(rule, { events: [login("203.0.113.7")] })).toEqual([]);
  });

  it("an allowed IP (our own address for other rules) is NOT exempt: admin SSH must come through the tunnel", () => {
    const findings = run(rule, { events: [login("203.0.113.7")], settings: { ...tunnel, allowedIps: ["203.0.113.0/24"] } });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "critical" });
  });

  it("SFTP logins are not admin SSH", () => {
    expect(run(rule, { events: [ev({ kind: "ssh.sftp.login.success", ip: "203.0.113.7" })], settings: tunnel })).toEqual([]);
  });

  it("a buffered login (occurred 3 h ago, arrived 1 min ago) still fires – windows use arrival time (R9)", () => {
    const late = ev({ kind: "ssh.login.success", ip: "203.0.113.7", actorName: "konrad", occurredAt: ago(3 * 3600), receivedAt: ago(60) });
    const findings = run(rule, { events: [late], settings: tunnel });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ groupKey: "ip:203.0.113.7", severity: "critical" });
  });
});
