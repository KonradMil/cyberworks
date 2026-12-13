/** Spec §8: a source reported dropped events (`custom.source.dropped`, stored by the heartbeat) in the window. */
import { z } from "zod";
import { t } from "@/i18n";
import { sourceKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceName, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["source-dropping"];

export const sourceDropping: RuleDef<Params> = {
  id: "source-dropping",
  severity: "info",
  defaults: { windowMinutes: 10 },
  paramsSchema,
  kinds: ["custom.source.dropped"],
  attributeKeys: ["dropped"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, sources }) {
    const findings: Finding[] = [];
    for (const [sourceId, group] of groupBy(events, (e) => e.sourceId)) {
      const count = group.reduce((sum, e) => sum + (typeof e.attributes.dropped === "number" ? e.attributes.dropped : 0), 0);
      const v = { source: sourceName(sources, sourceId), count, minutes: params.windowMinutes };
      findings.push({
        groupKey: sourceKey(sourceId),
        title: text.title(v),
        reason: text.reason(v),
        severity: "info",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: [sourceId],
      });
    }
    return findings;
  },
};
