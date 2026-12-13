/**
 * Spec §8: an unusually large data export – more than 3× the account's 30-day median (precomputed by `loadWindow`,
 * {@link HistoryReader.exportMedian}, over exports before the window) or more than 10 000 records. Exports below
 * `minRecords` (100) never fire – a tiny median would otherwise flag a 4-record export. Keyed by account.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { accountKey, accountOf } from "../keys";
import type { EventRow, Finding, RuleDef } from "../types";
import { groupBy, refsOf, sourceIdsOf, windowMinutesSchema } from "../util";

const paramsSchema = z.object({
  multiplier: z.number().gt(1),
  minRecords: z.number().int().min(1),
  maxRecords: z.number().int().min(1),
  lookbackDays: z.number().int().min(1).max(90),
  windowMinutes: windowMinutesSchema,
});
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["large-export"];

function recordsOf(e: EventRow): number | null {
  const records = e.attributes.records;
  return typeof records === "number" && Number.isFinite(records) ? records : null;
}

export const largeExport: RuleDef<Params> = {
  id: "large-export",
  severity: "warning",
  defaults: { multiplier: 3, minRecords: 100, maxRecords: 10_000, lookbackDays: 30, windowMinutes: 10 },
  paramsSchema,
  kinds: ["data.export"],
  attributeKeys: ["records"],
  windowMinutes: (p) => p.windowMinutes,
  needs: (p) => ({ exportLookbackDays: p.lookbackDays }),
  evaluate({ events, params, history }) {
    const findings: Finding[] = [];
    for (const [account, group] of groupBy(events, accountOf)) {
      const median = history.exportMedian(account);
      const large = group.filter((e) => {
        const records = recordsOf(e);
        if (records === null || records < params.minRecords) return false;
        return records > params.maxRecords || (median !== null && records > params.multiplier * median);
      });
      if (large.length === 0) continue;
      const records = Math.max(...large.map((e) => recordsOf(e)!));
      const reason =
        records > params.maxRecords
          ? text.reasonOverLimit({ records, limit: params.maxRecords })
          : text.reasonOverMedian({ records, multiplier: params.multiplier, median: median!, days: params.lookbackDays });
      findings.push({
        groupKey: accountKey(account),
        title: text.title({ records }),
        reason,
        severity: "warning",
        eventRefs: refsOf(large),
        eventCount: large.length,
        sourceIds: sourceIdsOf(large),
      });
    }
    return findings;
  },
};
