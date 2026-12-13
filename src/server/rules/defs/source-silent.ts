/**
 * Spec §8: a source has not reported (heartbeat or any authenticated ingest, both set `lastSeenAt`) for more than
 * 3× its `expectedIntervalSeconds`. Disabled sources, sources never seen and WatchWorks' own source are skipped.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { INTERNAL_SOURCE_NAME } from "@/server/sources/service";
import { sourceKey } from "../keys";
import type { Finding, RuleDef } from "../types";
import { sourceName } from "../util";

const paramsSchema = z.object({ intervalMultiplier: z.number().gt(0) });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["source-silent"];

export const sourceSilent: RuleDef<Params> = {
  id: "source-silent",
  severity: "warning",
  defaults: { intervalMultiplier: 3 },
  paramsSchema,
  kinds: [],
  windowMinutes: () => 1,
  evaluate({ sources, now, params }) {
    const findings: Finding[] = [];
    for (const s of sources) {
      if (s.disabledAt || !s.lastSeenAt || s.name === INTERNAL_SOURCE_NAME) continue;
      const silentMs = now.getTime() - s.lastSeenAt.getTime();
      if (silentMs <= params.intervalMultiplier * s.expectedIntervalSeconds * 1000) continue;
      const v = { source: sourceName(sources, s.id), minutes: Math.floor(silentMs / 60_000), interval: s.expectedIntervalSeconds };
      findings.push({
        groupKey: sourceKey(s.id),
        title: text.title(v),
        reason: text.reason(v),
        severity: "warning",
        eventRefs: [],
        eventCount: 0,
        sourceIds: [s.id],
      });
    }
    return findings;
  },
};
