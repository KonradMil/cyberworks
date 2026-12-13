/** Spec §8: ≥ 5 distinct trap paths (`http.suspicious_path` targets) in 5 min from one address. */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["trap-paths"];
const EXAMPLES = 3;
const EXAMPLE_MAX_LENGTH = 40;

export const trapPaths: RuleDef<Params> = {
  id: "trap-paths",
  severity: "warning",
  defaults: { threshold: 5, windowMinutes: 5 },
  paramsSchema,
  kinds: ["http.suspicious_path"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const findings: Finding[] = [];
    for (const [ip, group] of groupBy(events, (e) => (e.ip && e.target && !allowed(e.ip) ? e.ip : null))) {
      const paths = [...new Set(group.map((e) => e.target!))];
      if (paths.length < params.threshold) continue;
      const examples = paths
        .slice(0, EXAMPLES)
        .map((p) => (p.length > EXAMPLE_MAX_LENGTH ? `${p.slice(0, EXAMPLE_MAX_LENGTH)}…` : p))
        .join(", ");
      const v = { ip, count: paths.length, minutes: params.windowMinutes, threshold: params.threshold, examples };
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
