/**
 * Spec §8: a successful login on an account that had ≥ 5 failed logins in the 30 minutes before it (critical).
 *
 * Identity (ruling R10): a failure belongs to a success when their `actorSub` match or their `actorKey` match (both
 * non-null). Pre-authentication failures usually carry only the HMAC key, the success carries the sub – and the key
 * too, when the source follows the contract. One finding per account (the success's sub, else its key), built from
 * the latest qualifying success. Events are loaded for `windowMinutes` + {@link LOAD_MARGIN_MINUTES} so failures
 * just over the edge of one run's window are still seen by the next.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { accountKey, accountOf } from "../keys";
import type { EventRow, Finding, RuleDef } from "../types";
import { refsOf, sourceIdsOf, thresholdSchema, windowMinutesSchema } from "../util";

const paramsSchema = z.object({ threshold: thresholdSchema, windowMinutes: windowMinutesSchema });
type Params = z.infer<typeof paramsSchema>;
const text = t.rules.defs["login-success-after-failures"];
export const LOAD_MARGIN_MINUTES = 2;

function sameAccount(failure: EventRow, success: EventRow): boolean {
  return (
    (success.actorSub !== null && failure.actorSub === success.actorSub) ||
    (success.actorKey !== null && failure.actorKey === success.actorKey)
  );
}

export const loginSuccessAfterFailures: RuleDef<Params> = {
  id: "login-success-after-failures",
  severity: "critical",
  defaults: { threshold: 5, windowMinutes: 30 },
  paramsSchema,
  kinds: ["auth.login.success", "auth.login.failure"],
  windowMinutes: (p) => p.windowMinutes + LOAD_MARGIN_MINUTES,
  evaluate({ events, params }) {
    const spanMs = params.windowMinutes * 60_000;
    const failures = events.filter((e) => e.kind === "auth.login.failure" && (e.actorSub !== null || e.actorKey !== null));
    const hits = new Map<string, { success: EventRow; before: EventRow[] }>();
    for (const success of events) {
      if (success.kind !== "auth.login.success") continue;
      const account = accountOf(success);
      if (account === null) continue;
      const at = success.occurredAt.getTime();
      const before = failures.filter(
        (f) => f.occurredAt.getTime() < at && f.occurredAt.getTime() >= at - spanMs && sameAccount(f, success),
      );
      if (before.length < params.threshold) continue;
      const previous = hits.get(account);
      if (!previous || at > previous.success.occurredAt.getTime()) hits.set(account, { success, before });
    }
    const findings: Finding[] = [];
    for (const [account, hit] of hits) {
      const related = [hit.success, ...hit.before];
      const v = { failures: hit.before.length, minutes: params.windowMinutes, threshold: params.threshold };
      findings.push({
        groupKey: accountKey(account),
        title: text.title(),
        reason: text.reason(v),
        severity: "critical",
        eventRefs: refsOf(related),
        eventCount: related.length,
        sourceIds: sourceIdsOf(related),
      });
    }
    return findings;
  },
};
