/**
 * Spec §7/§8: the same address in `crowdsec.decision` from ≥ 2 sources (servers) within 24 h (info). Only local
 * detections count (`attributes.origin` in `origins`, default `crowdsec`; ruling R12): community-blocklist decisions
 * (`CAPI`, `lists`) arrive on every server at once and would flood.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

const paramsSchema = z.object({
  minSources: z.number().int().min(2),
  origins: z.array(z.string().min(1)).min(1),
  windowMinutes: windowMinutesSchema,
});
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["crowdsec-multi-server"];

export const crowdsecMultiServer: RuleDef<Params> = {
  id: "crowdsec-multi-server",
  severity: "info",
  defaults: { minSources: 2, origins: ["crowdsec"], windowMinutes: 24 * 60 },
  paramsSchema,
  kinds: ["crowdsec.decision"],
  attributeKeys: ["origin"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const origins = new Set(params.origins.map((o) => o.toLowerCase()));
    const local = events.filter((e) => typeof e.attributes.origin === "string" && origins.has(e.attributes.origin.toLowerCase()));
    const findings: Finding[] = [];
    for (const [ip, group] of groupBy(local, (e) => (e.ip && !allowed(e.ip) ? e.ip : null))) {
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
