/**
 * Spec §8: an owner/admin logs in from a country not seen for that account in 90 days. The look-up is precomputed
 * by `loadWindow` ({@link HistoryReader.countryFirstSeen}); accounts without any earlier login have no baseline
 * and do not trigger.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { accountCountryKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

const paramsSchema = z.object({
  roles: z.array(z.string().min(1)).min(1),
  lookbackDays: z.number().int().min(1).max(90),
  windowMinutes: windowMinutesSchema,
});
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["admin-new-country"];

export const adminNewCountry: RuleDef<Params> = {
  id: "admin-new-country",
  severity: "warning",
  defaults: { roles: ["owner", "admin"], lookbackDays: 90, windowMinutes: 10 },
  paramsSchema,
  kinds: ["auth.login.success"],
  windowMinutes: (p) => p.windowMinutes,
  needs: (p) => ({ countryLookbackDays: p.lookbackDays }),
  evaluate({ events, params, history }) {
    const roles = new Set(params.roles);
    const hits = events.filter(
      (e) =>
        e.actorSub &&
        e.country &&
        e.actorRole &&
        roles.has(e.actorRole) &&
        history.countryFirstSeen(e.actorSub, e.country.toUpperCase(), e.occurredAt),
    );
    const findings: Finding[] = [];
    for (const [key, group] of groupBy(hits, (e) => accountCountryKey(e.actorSub!, e.country!))) {
      const first = group[0]!;
      const v = { country: first.country!.toUpperCase(), role: first.actorRole!, days: params.lookbackDays };
      findings.push({
        groupKey: key,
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
