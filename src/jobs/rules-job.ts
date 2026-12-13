/**
 * `rules.run` (every minute, one at a time – queue policy `exclusive`, see definitions.ts): loads the shared window
 * once, evaluates every enabled rule, folds the findings into alerts and enqueues `alerts.notify` for opened and
 * escalated alerts. Each run is recorded in `rule_runs`; a rule that throws is logged and recorded there, the other
 * rules still run. Kinds whose rows hit the load cap become an `engine-truncated` alert (ruling R13).
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { ruleRuns } from "@/db/schema";
import { t } from "@/i18n";
import { applyFindings, ENGINE_TRUNCATED_RULE_ID, type AlertId } from "@/server/alerts/service";
import { evaluateRule, type WindowData } from "@/server/rules/context";
import { kindKey } from "@/server/rules/keys";
import { effectiveRules, type AnyEffectiveRule } from "@/server/rules/registry";
import type { Finding } from "@/server/rules/types";
import { loadWindow, MAX_ROWS_PER_KIND } from "@/server/rules/window";
import { enqueue } from "./boss";

export type NotifyEnqueue = (alertId: AlertId) => Promise<void>;

/** Production enqueue: one waiting notification per alert (`short` policy + `singletonKey`). */
export const enqueueNotify: NotifyEnqueue = async (alertId) => {
  await enqueue("alerts.notify", { alertId }, { singletonKey: alertId });
};

export interface RunRulesOptions {
  now?: Date;
  enqueue?: NotifyEnqueue;
  /** Defaults to {@link effectiveRules}; tests pass their own. */
  rules?: AnyEffectiveRule[];
  /** Defaults to {@link MAX_ROWS_PER_KIND}. */
  maxRowsPerKind?: number;
}

export interface RunRulesResult {
  runId: number;
  opened: AlertId[];
  escalated: AlertId[];
  /** `<ruleId>: <message>` per failed rule (also stored, joined, in `rule_runs.error`). */
  errors: string[];
}

export function truncatedFindings(data: Pick<WindowData, "truncated">, limit: number): Finding[] {
  return data.truncated.map((kind) => ({
    groupKey: kindKey(kind),
    title: t.alerts.engineTruncated.title({ kind }),
    reason: t.alerts.engineTruncated.reason({ kind, limit }),
    severity: "warning",
    eventRefs: [],
    eventCount: limit,
    sourceIds: [],
  }));
}

export async function runRules(options: RunRulesOptions = {}): Promise<RunRulesResult> {
  const now = options.now ?? new Date();
  const notify = options.enqueue ?? enqueueNotify;
  const maxRowsPerKind = options.maxRowsPerKind ?? MAX_ROWS_PER_KIND;
  const [run] = await db.insert(ruleRuns).values({ startedAt: new Date() }).returning({ id: ruleRuns.id });
  const runId = run!.id;
  const result: RunRulesResult = { runId, opened: [], escalated: [], errors: [] };
  const notified = new Set<AlertId>();

  const fail = (ruleId: string, err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[rules] ${ruleId} failed:`, err);
    result.errors.push(`${ruleId}: ${message}`);
  };

  // Per rule: apply, then notify at once, so a later failure cannot swallow an earlier rule's notifications. A
  // finding that fails or an enqueue that fails is recorded and the rest carry on.
  const apply = async (ruleId: string, findings: Finding[]) => {
    const { opened, escalated, errors } = await applyFindings(ruleId, findings, now);
    result.opened.push(...opened);
    result.escalated.push(...escalated);
    for (const e of errors) result.errors.push(`${ruleId}: ${e}`);
    for (const id of [...opened, ...escalated]) {
      if (notified.has(id)) continue;
      notified.add(id);
      try {
        await notify(id);
      } catch (err) {
        fail(`${ruleId}: notify ${id}`, err);
      }
    }
  };

  try {
    const rules = options.rules ?? (await effectiveRules(now));
    const data = await loadWindow(rules, now, { maxRowsPerKind });
    for (const rule of rules) {
      try {
        await apply(rule.def.id, evaluateRule(rule, data));
      } catch (err) {
        fail(rule.def.id, err);
      }
    }
    if (data.truncated.length > 0) {
      try {
        await apply(ENGINE_TRUNCATED_RULE_ID, truncatedFindings(data, maxRowsPerKind));
      } catch (err) {
        fail(ENGINE_TRUNCATED_RULE_ID, err);
      }
    }
  } catch (err) {
    // Loading failed: nothing was evaluated. Record it and let pg-boss mark the job failed.
    fail("window", err);
    await finish(runId, result.errors);
    throw err;
  }
  await finish(runId, result.errors);
  return result;
}

async function finish(runId: number, errors: string[]): Promise<void> {
  await db
    .update(ruleRuns)
    .set({ finishedAt: new Date(), error: errors.length > 0 ? errors.join("\n") : null })
    .where(eq(ruleRuns.id, runId));
}
