import { describe, expect, it } from "vitest";
import { t } from "@/i18n";
import { RULES, RULE_IDS } from "./registry";

const LONGEST_IP = "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff";
const LONGEST_SOURCE = "x".repeat(39) + "…";

describe("rule registry", () => {
  it("has the 15 starter rules (spec §8) and serverworks-reported (§7b) with unique ids and valid defaults", () => {
    expect(RULE_IDS).toEqual([
      "login-failures-account",
      "login-failures-ip",
      "login-success-after-failures",
      "admin-new-country",
      "admin-granted",
      "ssh-admin-outside-tunnel",
      "wp-login-burst",
      "http-scan-ip",
      "trap-paths",
      "errors-5xx",
      "webhook-signatures",
      "large-export",
      "source-silent",
      "source-dropping",
      "crowdsec-multi-server",
      "serverworks-reported",
    ]);
    for (const rule of RULES) {
      expect(rule.paramsSchema.parse(rule.defaults)).toEqual(rule.defaults);
      expect(rule.windowMinutes(rule.defaults)).toBeGreaterThan(0);
      expect(t.rules.defs[rule.id as keyof typeof t.rules.defs].name.length).toBeGreaterThan(0);
    }
  });

  it("rejects windows over 24 h in every rule that has one (R11)", () => {
    for (const rule of RULES) {
      if (!("windowMinutes" in (rule.defaults as object))) continue;
      expect(rule.paramsSchema.safeParse({ ...rule.defaults, windowMinutes: 1441 }).success, rule.id).toBe(false);
      expect(rule.paramsSchema.safeParse({ ...rule.defaults, windowMinutes: 1440 }).success, rule.id).toBe(true);
    }
  });

  it("titles stay ≤ 80 chars with the longest IP, source name and large counts", () => {
    const v = { ip: LONGEST_IP, source: LONGEST_SOURCE, count: 1_000_000, records: 10_000_000, percent: "100,0", country: "PL" };
    for (const def of Object.values(t.rules.defs)) {
      for (const [key, fn] of Object.entries(def)) {
        if (!key.startsWith("title")) continue;
        expect((fn as (x: typeof v) => string)(v).length, key).toBeLessThanOrEqual(80);
      }
    }
  });
});
