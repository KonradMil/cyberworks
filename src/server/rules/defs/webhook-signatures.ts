/** Spec §8: ≥ 3 webhooks with an invalid signature in 10 min on one source. */
import { z } from "zod";
import { t } from "@/i18n";
import { sourceKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceName, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["webhook-signatures"];

export const webhookSignatures: RuleDef<Params> = {
  id: "webhook-signatures",
  severity: "warning",
  defaults: { threshold: 3, windowMinutes: 10 },
  paramsSchema,
  kinds: ["webhook.signature.invalid"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, sources }) {
    const findings: Finding[] = [];
    for (const [sourceId, group] of groupBy(events, (e) => e.sourceId)) {
      if (group.length < params.threshold) continue;
      const v = { source: sourceName(sources, sourceId), count: group.length, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: sourceKey(sourceId),
        title: text.title(v),
        reason: text.reason(v),
        severity: "warning",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: [sourceId],
      });
    }
    return findings;
  },
};
