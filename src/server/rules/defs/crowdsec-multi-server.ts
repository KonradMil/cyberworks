/** Spec §7/§8: the same address in `crowdsec.decision` from ≥ 2 sources (servers) within 24 h (info). */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ minSources: z.number().int().min(2), windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["crowdsec-multi-server"];

export const crowdsecMultiServer: RuleDef<Params> = {
  id: "crowdsec-multi-server",
  severity: "info",
  defaults: { minSources: 2, windowMinutes: 24 * 60 },
  paramsSchema,
  kinds: ["crowdsec.decision"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const findings: Finding[] = [];
    for (const [ip, group] of groupBy(events, (e) => (e.ip && !allowed(e.ip) ? e.ip : null))) {
      const sourceIds = sourceIdsOf(group);
      if (sourceIds.length < params.minSources) continue;
      const v = { ip, count: sourceIds.length, hours: Math.round(params.windowMinutes / 60), threshold: params.minSources };
      findings.push({
        groupKey: ipKey(ip),
        title: text.title(v),
        reason: text.reason(v),
        severity: "info",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds,
      });
    }
    return findings;
  },
};
