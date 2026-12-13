/** Spec §8: a series of failed logins on one account (≥ 10 in 10 min). Keyed by `actorSub`, else `actorKey`. */
import { z } from "zod";
import { t } from "@/i18n";
import { accountKey, accountOf } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["login-failures-account"];

export const loginFailuresAccount: RuleDef<Params> = {
  id: "login-failures-account",
  severity: "warning",
  defaults: { threshold: 10, windowMinutes: 10 },
  paramsSchema,
  kinds: ["auth.login.failure"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params }) {
    const findings: Finding[] = [];
    for (const [account, group] of groupBy(events, accountOf)) {
      if (group.length < params.threshold) continue;
      const v = { count: group.length, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: accountKey(account),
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
