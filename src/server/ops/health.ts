/**
 * Self-health for `GET /api/health`: the database answers (within {@link HEALTH_DB_TIMEOUT_MS}) and the last
 * finished `rule_runs` row is under {@link RULES_MAX_AGE_MS} old. Only `ok`/`fail` per part – no data, no error text.
 */
import { desc, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { ruleRuns } from "@/db/schema";

export const HEALTH_DB_TIMEOUT_MS = 2_000;
export const RULES_MAX_AGE_MS = 5 * 60_000;

type Part = "ok" | "fail";
export interface Health {
  status: 200 | 503;
  body: { db: Part; rules: Part };
}

/**
 * Newest finished run. Runs never overlap (`rules.run` is `exclusive`), so the highest id with `finished_at` set is
 * the last one to finish – the primary key answers this without scanning 13 months of rows.
 */
export async function lastFinishedRuleRun(): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: ruleRuns.finishedAt })
    .from(ruleRuns)
    .where(isNotNull(ruleRuns.finishedAt))
    .orderBy(desc(ruleRuns.id))
    .limit(1);
  return row?.finishedAt ?? null;
}

export interface HealthOptions {
  now?: Date;
  timeoutMs?: number;
  /** Defaults to {@link lastFinishedRuleRun}; tests inject a failing or hanging one. */
  lastFinishedRun?: () => Promise<Date | null>;
}

const TIMED_OUT = Symbol("timeout");

export async function checkHealth(options: HealthOptions = {}): Promise<Health> {
  const timeoutMs = options.timeoutMs ?? HEALTH_DB_TIMEOUT_MS;
  const query = options.lastFinishedRun ?? lastFinishedRuleRun;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finishedAt: Date | null;
  try {
    const result = await Promise.race([
      query(),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      }),
    ]);
    if (result === TIMED_OUT) return { status: 503, body: { db: "fail", rules: "fail" } };
    finishedAt = result;
  } catch {
    return { status: 503, body: { db: "fail", rules: "fail" } };
  } finally {
    clearTimeout(timer);
  }
  // Read the clock after the query: a slow answer must not make a fresh run look older than it is.
  const now = options.now ?? new Date();
  const rules: Part = finishedAt !== null && now.getTime() - finishedAt.getTime() < RULES_MAX_AGE_MS ? "ok" : "fail";
  return { status: rules === "ok" ? 200 : 503, body: { db: "ok", rules } };
}
