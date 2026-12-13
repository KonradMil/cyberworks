/** Spec §8: more than 5% of a source's requests end in 5xx over 5 min (only with ≥ 100 requests in the window). */
import { z } from "zod";
import { t } from "@/i18n";
import { sourceKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, percent, sourceName, windowMinutesSchema } from "../util";

const paramsSchema = z.object({
  thresholdPercent: z.number().gt(0).max(100),
  minRequests: z.number().int().min(1),
  windowMinutes: windowMinutesSchema,
});
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["errors-5xx"];

export const errors5xx: RuleDef<Params> = {
  id: "errors-5xx",
  severity: "warning",
  defaults: { thresholdPercent: 5, minRequests: 100, windowMinutes: 5 },
  paramsSchema,
  kinds: [],
  windowMinutes: (p) => p.windowMinutes,
  needs: () => ({ traffic: true }),
  evaluate({ traffic, params, sources }) {
    const findings: Finding[] = [];
    for (const [sourceId, rows] of groupBy(traffic, (r) => r.sourceId)) {
      const total = rows.reduce((sum, r) => sum + r.status2xx + r.status3xx + r.status4xx + r.status5xx, 0);
      const errors = rows.reduce((sum, r) => sum + r.status5xx, 0);
      if (total < params.minRequests || errors * 100 <= params.thresholdPercent * total) continue;
      const v = {
        source: sourceName(sources, sourceId),
        percent: percent(errors, total),
        errors,
        total,
        minutes: params.windowMinutes,
        threshold: params.thresholdPercent,
      };
      findings.push({
        groupKey: sourceKey(sourceId),
        title: text.title(v),
        reason: text.reason(v),
        severity: "warning",
        eventRefs: [],
        eventCount: errors,
        sourceIds: [sourceId],
      });
    }
    return findings;
  },
};
