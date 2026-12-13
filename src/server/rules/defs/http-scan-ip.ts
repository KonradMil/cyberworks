/**
 * Spec §8: a jump of 401/403/404 responses from one address (≥ 100 in 5 min), summed over `traffic_top_ips`
 * (`errors4xx`) across minutes and sources. Traffic rows are not events, so findings carry no event refs.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["http-scan-ip"];

export const httpScanIp: RuleDef<Params> = {
  id: "http-scan-ip",
  severity: "warning",
  defaults: { threshold: 100, windowMinutes: 5 },
  paramsSchema,
  kinds: [],
  windowMinutes: (p) => p.windowMinutes,
  needs: () => ({ topIps: true }),
  evaluate({ topIps, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const findings: Finding[] = [];
    for (const [ip, rows] of groupBy(topIps, (r) => (allowed(r.ip) ? null : r.ip))) {
      const count = rows.reduce((sum, r) => sum + r.errors4xx, 0);
      if (count < params.threshold) continue;
      const v = { ip, count, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: ipKey(ip),
        title: text.title(v),
        reason: text.reason(v),
        severity: "warning",
        eventRefs: [],
        eventCount: count,
        sourceIds: sourceIdsOf(rows),
      });
    }
    return findings;
  },
};
