/** Spec §8: a series of failed logins from one address across several accounts (≥ 20 in 10 min, ≥ 2 accounts). */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { accountOf, ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({
  threshold: thresholdSchema,
  minAccounts: z.number().int().min(1),
  windowMinutes: windowMinutesSchema,
});
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["login-failures-ip"];

export const loginFailuresIp: RuleDef<Params> = {
  id: "login-failures-ip",
  severity: "warning",
  defaults: { threshold: 20, minAccounts: 2, windowMinutes: 10 },
  paramsSchema,
  kinds: ["auth.login.failure"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const findings: Finding[] = [];
    for (const [ip, group] of groupBy(events, (e) => (e.ip && !allowed(e.ip) ? e.ip : null))) {
      if (group.length < params.threshold) continue;
      const accounts = new Set(group.map(accountOf).filter((a) => a !== null)).size;
      if (accounts < params.minAccounts) continue;
      const v = { ip, count: group.length, accounts, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: ipKey(ip),
        title: text.title(v),
        reason: text.reason(v),
        severity: "warning",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: sourceIdsOf(group),
      });
    }
    return findings;
  },
};
