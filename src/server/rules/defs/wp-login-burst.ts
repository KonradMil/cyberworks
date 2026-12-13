/**
 * Spec §7a/§8 (WordPress servers): ≥ 30 POSTs to `/wp-login.php` or `/xmlrpc.php` in 5 min from one address. The
 * agent reports them as `http.suspicious_path` with `attributes.method`; the target's query string and case are
 * ignored.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { compileIpList } from "../ip-list";
import { ipKey } from "../keys";
import type { EventRow, Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["wp-login-burst"];
const WP_LOGIN_PATHS = new Set(["/wp-login.php", "/xmlrpc.php"]);

function isWpLoginPost(e: EventRow): boolean {
  const method = e.attributes.method;
  if (typeof method !== "string" || method.toUpperCase() !== "POST" || !e.target) return false;
  const path = e.target.split(/[?#]/, 1)[0]!.toLowerCase();
  return WP_LOGIN_PATHS.has(path);
}

export const wpLoginBurst: RuleDef<Params> = {
  id: "wp-login-burst",
  severity: "warning",
  defaults: { threshold: 30, windowMinutes: 5 },
  paramsSchema,
  kinds: ["http.suspicious_path"],
  attributeKeys: ["method"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, settings }) {
    const allowed = compileIpList(settings.allowedIps);
    const findings: Finding[] = [];
    const posts = events.filter(isWpLoginPost);
    for (const [ip, group] of groupBy(posts, (e) => (e.ip && !allowed(e.ip) ? e.ip : null))) {
      if (group.length < params.threshold) continue;
      const v = { ip, count: group.length, minutes: params.windowMinutes, threshold: params.threshold };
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
