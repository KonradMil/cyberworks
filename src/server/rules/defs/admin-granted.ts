/**
 * Spec §8: every admin grant is reported (info); a grant outside 07:00–21:00 Europe/Warsaw local time is critical.
 * Local time comes from `date-fns-tz` (DST-aware), never from a fixed offset. Keyed by the granted account
 * (`target`), else the actor.
 */
import { formatInTimeZone } from "date-fns-tz";
import { z } from "zod";
import { t } from "@/i18n";
import { accountKey, accountOf } from "../keys";
import type { Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

export const BUSINESS_TIME_ZONE = "Europe/Warsaw";

const paramsSchema = z
  .object({
    fromHour: z.number().int().min(0).max(23),
    toHour: z.number().int().min(1).max(24),
    windowMinutes: windowMinutesSchema,
  })
  .refine((p) => p.fromHour < p.toHour, { message: "fromHour must be before toHour" });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["admin-granted"];

const pad = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** `HH:mm` in Warsaw local time and whether it falls inside [fromHour, toHour). */
export function warsawTime(at: Date, fromHour: number, toHour: number): { time: string; inside: boolean } {
  const time = formatInTimeZone(at, BUSINESS_TIME_ZONE, "HH:mm");
  const [h, m] = time.split(":").map(Number) as [number, number];
  const minutes = h * 60 + m;
  return { time, inside: minutes >= fromHour * 60 && minutes < toHour * 60 };
}

export const adminGranted: RuleDef<Params> = {
  id: "admin-granted",
  severity: "info",
  defaults: { fromHour: 7, toHour: 21, windowMinutes: 10 },
  paramsSchema,
  kinds: ["auth.admin.granted"],
  windowMinutes: (p) => p.windowMinutes,
  evaluate({ events, params }) {
    const findings: Finding[] = [];
    for (const [account, group] of groupBy(events, (e) => e.target ?? accountOf(e))) {
      const timed = group.map((e) => ({ e, ...warsawTime(e.occurredAt, params.fromHour, params.toHour) }));
      // Report the latest off-hours grant if there is one, else the latest grant.
      const offHours = timed.filter((x) => !x.inside);
      const shown = (offHours.length > 0 ? offHours : timed).at(-1)!;
      const critical = offHours.length > 0;
      findings.push({
        groupKey: accountKey(account),
        title: critical ? text.titleOffHours() : text.title(),
        reason: critical
          ? text.reasonOffHours({ time: shown.time, from: pad(params.fromHour), to: pad(params.toHour) })
          : text.reason({ time: shown.time }),
        severity: critical ? "critical" : "info",
        eventRefs: refsOf(group),
        eventCount: group.length,
        sourceIds: sourceIdsOf(group),
      });
    }
    return findings;
  },
};
