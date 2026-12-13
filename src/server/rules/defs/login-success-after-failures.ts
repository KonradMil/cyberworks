/**
 * Spec §8: a successful login on an account that had ≥ 5 failed logins in the 30 minutes before it (critical).
 * One finding per account, built from its latest qualifying success.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { accountKey, accountOf } from "../keys";
import type { EventRow, Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["login-success-after-failures"];

export const loginSuccessAfterFailures: RuleDef<Params> = {
  id: "login-success-after-failures",
  severity: "critical",
  defaults: { threshold: 5, windowMinutes: 30 },
  paramsSchema,
  kinds: ["auth.login.success", "auth.login.failure"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params }) {
    const spanMs = params.windowMinutes * 60_000;
    const findings: Finding[] = [];
    for (const [account, group] of groupBy(events, accountOf)) {
      const failures = group.filter((e) => e.kind === "auth.login.failure");
      if (failures.length < params.threshold) continue;
      let hit: { success: EventRow; before: EventRow[] } | null = null;
      for (const success of group.filter((e) => e.kind === "auth.login.success")) {
        const at = success.occurredAt.getTime();
        const before = failures.filter((f) => f.occurredAt.getTime() < at && f.occurredAt.getTime() >= at - spanMs);
        if (before.length >= params.threshold && (!hit || at > hit.success.occurredAt.getTime())) hit = { success, before };
      }
      if (!hit) continue;
      const related = [hit.success, ...hit.before];
      const v = { failures: hit.before.length, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: accountKey(account),
        title: text.title(),
        reason: text.reason(v),
        severity: "critical",
        eventRefs: refsOf(related),
        eventCount: related.length,
        sourceIds: sourceIdsOf(related),
      });
    }
    return findings;
  },
};
