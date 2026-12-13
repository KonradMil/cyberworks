/**
 * Self-health for `GET /api/health`. Only `ok`/`fail` per part – no data, no error text:
 * - `db`: the database answers within {@link HEALTH_DB_TIMEOUT_MS};
 * - `rules`: the newest *succeeded* `rule_runs` row (window loaded, every rule attempted) finished under
 *   {@link RULES_MAX_AGE_MS} ago, and no rule has failed in every run of the last {@link RULE_FAILING_WINDOW_MS};
 * - `notify`: no alert has waited for its notification longer than 15 minutes and some recipient gets e-mails
 *   (src/server/ops/notify-state.ts).
 */
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { ruleRuns } from "@/db/schema";
import { loadNotifyState, notifyFailing, type NotifyState } from "./notify-state";

export const HEALTH_DB_TIMEOUT_MS = 2_000;
export const RULES_MAX_AGE_MS = 5 * 60_000;
/** A rule that failed in every run finished in this span makes `rules` fail. */
export const RULE_FAILING_WINDOW_MS = 10 * 60_000;
/** Runs read for the persistent-failure check (one per minute, so ten minutes fit with room to spare). */
const RECENT_RUNS = 15;

type Part = "ok" | "fail";
export interface Health {
  status: 200 | 503;
  body: { db: Part; rules: Part; notify: Part };
}

export interface HealthState {
  /** `finished_at` of the newest succeeded run (null = none yet). */
  lastSucceededRunAt: Date | null;
  /** Rules that failed in every run finished in the last {@link RULE_FAILING_WINDOW_MS} (none when no run). */
  persistentlyFailingRules: string[];
  notify: NotifyState;
}

/**
 * Newest succeeded run. Runs never overlap (`rules.run` is `exclusive`), so the highest id with `succeeded` is the
 * last one to succeed – walking the primary key backwards answers this without scanning 13 months of rows.
 */
export async function lastSucceededRuleRun(): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: ruleRuns.finishedAt })
    .from(ruleRuns)
    .where(and(isNotNull(ruleRuns.finishedAt), eq(ruleRuns.succeeded, true)))
    .orderBy(desc(ruleRuns.id))
    .limit(1);
  return row?.finishedAt ?? null;
}

/** Rule ids present in `failedRules` of every run finished within the span before `now` (at least one run). */
export async function persistentlyFailingRules(now: Date): Promise<string[]> {
  const rows = await db
    .select({ finishedAt: ruleRuns.finishedAt, failedRules: ruleRuns.failedRules })
    .from(ruleRuns)
    .where(isNotNull(ruleRuns.finishedAt))
    .orderBy(desc(ruleRuns.id))
    .limit(RECENT_RUNS);
  const from = now.getTime() - RULE_FAILING_WINDOW_MS;
  const recent = rows.filter((r) => r.finishedAt!.getTime() >= from && r.finishedAt!.getTime() <= now.getTime());
  if (recent.length === 0) return [];
  return recent.slice(1).reduce((common, r) => common.filter((id) => r.failedRules.includes(id)), recent[0]!.failedRules);
}

export async function loadHealthState(now: Date): Promise<HealthState> {
  const [lastSucceededRunAt, failing, notify] = await Promise.all([
    lastSucceededRuleRun(),
    persistentlyFailingRules(now),
    loadNotifyState(now),
  ]);
  return { lastSucceededRunAt, persistentlyFailingRules: failing, notify };
}

export interface HealthOptions {
  now?: Date;
  timeoutMs?: number;
  /** Defaults to {@link loadHealthState}; tests inject a failing, hanging or fixed one. */
  load?: (now: Date) => Promise<HealthState>;
}

const TIMED_OUT = Symbol("timeout");
const DOWN: Health = { status: 503, body: { db: "fail", rules: "fail", notify: "fail" } };

export async function checkHealth(options: HealthOptions = {}): Promise<Health> {
  const timeoutMs = options.timeoutMs ?? HEALTH_DB_TIMEOUT_MS;
  const load = options.load ?? loadHealthState;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: HealthState;
  try {
    const result = await Promise.race([
      load(options.now ?? new Date()),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      }),
    ]);
    if (result === TIMED_OUT) return DOWN;
    state = result;
  } catch {
    return DOWN;
  } finally {
    clearTimeout(timer);
  }
  // Read the clock after the query: a slow answer must not make a fresh run look older than it is.
  const now = options.now ?? new Date();
  const fresh =
    state.lastSucceededRunAt !== null && now.getTime() - state.lastSucceededRunAt.getTime() < RULES_MAX_AGE_MS;
  const rules: Part = fresh && state.persistentlyFailingRules.length === 0 ? "ok" : "fail";
  const notify: Part = notifyFailing(state.notify) ? "fail" : "ok";
  return { status: rules === "ok" && notify === "ok" ? 200 : 503, body: { db: "ok", rules, notify } };
}
