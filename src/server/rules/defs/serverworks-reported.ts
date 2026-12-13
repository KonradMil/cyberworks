/**
 * Spec §7b: ServerWorks (our Forge replacement on the bastion) reports what it does as `custom.serverworks.*` events.
 * Every such event with severity `warning` or `critical` – a failed deploy, a site down after a deploy, a PHP switch
 * rolled back, an upgrade that broke a site, a server unreachable, a key revocation that did not reach a server … –
 * opens an alert. ServerWorks decides how serious it is: the alert takes the event's severity (the highest in the
 * group), so only its critical events send an SMS. Grouped by (kind, target): repeats of the same failure on the same
 * app or server add to one alert. `info` and `notice` events stay in the event list only. Only events of the source
 * named `serverworks` count (ingest already refuses the namespace from any other source; this also covers events
 * stored before, or a source renamed later).
 */
import { z } from "zod";
import { t } from "@/i18n";
import { SERVERWORKS_KIND_PREFIX, SERVERWORKS_SOURCE_NAME, SEVERITIES, type Severity } from "@/server/ingest/contract";
import { kindTargetKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

export { SERVERWORKS_KIND_PREFIX };
const REPORTED: ReadonlySet<Severity> = new Set(["warning", "critical"]);
const TITLE_MAX = 80;

const paramsSchema = z.object({ windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["serverworks-reported"];

const rank = (severity: Severity) => SEVERITIES.indexOf(severity);

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export const serverworksReported: RuleDef<Params> = {
  id: "serverworks-reported",
  severity: "warning",
  defaults: { windowMinutes: 10 },
  paramsSchema,
  kinds: [],
  kindPrefixes: [SERVERWORKS_KIND_PREFIX],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params, sources }) {
    const serverworks = new Set(sources.filter((s) => s.name === SERVERWORKS_SOURCE_NAME).map((s) => s.id));
    const reported = events.filter(
      (e) => serverworks.has(e.sourceId) && e.kind.startsWith(SERVERWORKS_KIND_PREFIX) && REPORTED.has(e.severity),
    );
    const findings: Finding[] = [];
    for (const [groupKey, group] of groupBy(reported, (e) => kindTargetKey(e.kind, e.target))) {
      const latest = group.at(-1)!;
      const severity = group.reduce<Severity>((max, e) => (rank(e.severity) > rank(max) ? e.severity : max), "warning");
      const event = latest.kind.slice(SERVERWORKS_KIND_PREFIX.length);
      const target = latest.target ?? text.noTarget;
      findings.push({
        groupKey,
        title: clip(text.title({ event, target }), TITLE_MAX),
        reason: text.reason({ event, target, severity: t.notify.severity[severity], count: group.length, minutes: params.windowMinutes }),
        severity,
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: sourceIdsOf(group),
      });
    }
    return findings;
  },
};
