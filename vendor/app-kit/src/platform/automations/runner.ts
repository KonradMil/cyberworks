/**
 * Executing runs (the app's worker: `runLoop`).
 *
 * - Claim: due `pending` runs (and `running` ones whose lease expired – a crashed worker) of OPERATIONAL tenants
 *   only (the app's own `operational()` condition); `FOR UPDATE SKIP LOCKED` + a lease make several workers safe.
 * - Execute: the rule as it is NOW is validated against the company's environment (a deleted option or a disabled
 *   app fails the run with the reason); the trigger's object is loaded once and kept in `snapshot` while the run may
 *   be retried (retries render identical inputs, so idempotency keys replay instead of conflicting).
 * - Retries: transient failures go back to `pending` with backoff up to `maxAttempts`; completed steps are re-sent
 *   with the same keys and replayed by their targets; a run not done 20 h after its first attempt fails (`expired`).
 * - Final failures in a row are counted per rule; at `failuresToDisable` the rule is disabled with a visible reason.
 * - `onRunFinished` (usage counting, audit) is called for every final outcome, in the settling transaction.
 */
import { and, asc, eq, inArray, lte, or, sql } from "drizzle-orm";
import { appOfAction, executeRule, validateRule, type RuleDefinition, type StepRecord, type TriggerScope } from "../../automations";
import { column, type AnyPgDatabase } from "../db";
import { parseRef } from "../refs";
import type { AutomationEnv, HostCore, HostTenant } from "./core";
import { invokeStep } from "./invoke";
import { failedStepError, issuesSummary } from "./messages";
import { BUTTON_RUN, EXPIRE_AFTER_MS, retryOrFail, RUN_LEASE_MS, runBackoffMs, SCHEDULE_RUN, stepIdempotencyKey } from "./policy";
import { toDefinition } from "./repository";
import { fireDueSchedules } from "./schedule";
import { isBuiltin } from "./builtin";
import { countUsage, scriptIssues } from "./scripts";
import type { RunRow } from "./tables";

const CLAIM_BATCH = 10;
const POLL_MS = 2_000;

interface Final {
  state: "succeeded" | "failed" | "skipped" | "pending";
  reason?: string | null;
  error?: string | null;
  steps?: StepRecord[];
}

export interface RunnerOptions {
  /** Claim runs of this tenant only (tests sharing one database). */
  onlyTenantId?: string;
}

/** Claims up to `limit` due runs (state `running`, lease set, attempt counted). */
export async function claimDueRuns(h: HostCore, opts: RunnerOptions = {}, limit = CLAIM_BATCH): Promise<Array<{ id: string; tenantId: string }>> {
  const now = h.now();
  const u = h.uc;
  const ten = h.o.tenants;
  return h.db().transaction(async (tx) => {
    const due = (await tx
      .select({ id: u("id"), tenantId: u(h.runs.tenantKey) })
      .from(h.runs.table)
      .innerJoin(ten.table, eq(column(ten.table, ten.idKey), u(h.runs.tenantKey)))
      .where(
        and(
          ten.operational(),
          opts.onlyTenantId ? eq(u(h.runs.tenantKey), opts.onlyTenantId) : undefined,
          or(and(eq(u("state"), "pending"), lte(u("nextAttemptAt"), now)), and(eq(u("state"), "running"), lte(u("lockedUntil"), now))),
        ),
      )
      .orderBy(asc(u("nextAttemptAt")))
      .limit(limit)
      .for("update", { of: h.runs.table, skipLocked: true })) as Array<{ id: string; tenantId: string }>;
    if (due.length === 0) return [];
    await tx
      .update(h.runs.table)
      .set({
        state: "running",
        lockedUntil: new Date(now.getTime() + RUN_LEASE_MS),
        attempts: sql`${u("attempts")} + 1`,
        startedAt: sql`coalesce(${u("startedAt")}, ${now.toISOString()}::timestamptz)`,
      } as never)
      .where(inArray(u("id"), due.map((d) => d.id)));
    return due;
  });
}

async function settle(h: HostCore, tenant: HostTenant, run: RunRow, f: Final, now: Date): Promise<void> {
  const finished = f.state !== "pending";
  const durationMs = (f.steps ?? []).reduce((a, s) => a + (s.durationMs ?? 0), 0);
  await h.db().transaction(async (tx) => {
    await tx
      .update(h.runs.table)
      .set({
        state: f.state,
        reason: f.reason ?? null,
        error: f.error ?? null,
        ...(f.steps ? { steps: f.steps } : {}),
        lockedUntil: null,
        // A failed run keeps its snapshot: a manual retry must render the same inputs.
        ...(finished ? { finishedAt: now, durationMs, ...(f.state === "failed" ? {} : { snapshot: null }) } : { nextAttemptAt: new Date(now.getTime() + runBackoffMs(run.attempts)) }),
      } as never)
      .where(and(h.runScope(tenant.id), eq(h.uc("id"), run.id)));
    if (!finished) return;
    const [raw] = await tx.select().from(h.rules.table).where(and(h.ruleScope(tenant.id), eq(h.rc("id"), run.ruleId))).limit(1);
    const rule = raw ? h.toRule(raw) : null;
    let disable = false;
    if (rule) {
      const failures = f.state === "failed" ? rule.consecutiveFailures + 1 : f.state === "succeeded" ? 0 : rule.consecutiveFailures;
      disable = f.state === "failed" && failures >= h.limits.failuresToDisable && rule.enabled;
      await tx
        .update(h.rules.table)
        .set({
          lastRunAt: now,
          lastRunState: f.state,
          consecutiveFailures: failures,
          ...(disable ? { enabled: false, ...(h.hasSchedule ? { nextFireAt: null } : {}), disabledReason: h.texts.autoDisabled(failures, f.error ?? "") } : {}),
        } as never)
        .where(and(h.ruleScope(tenant.id), eq(h.rc("id"), rule.id)));
      if (disable) h.log.warn(`[automations] rule ${rule.id} disabled after ${failures} failed runs`);
    }
    await countUsage(h, tx, tenant.id, "automation_runs");
    if (h.o.onRunFinished) {
      const done: RunRow = { ...run, state: f.state, reason: f.reason ?? null, error: f.error ?? null, steps: f.steps ?? run.steps, finishedAt: now, durationMs };
      await h.o.onRunFinished(tx, { run: done, rule, tenant, state: f.state as "succeeded" | "failed" | "skipped", disabled: disable });
    }
  });
}

/** The trigger's scope: an event's fields, or a schedule's firing / a button's press (`event.fields`). */
export function triggerScopeOf(run: Pick<RunRow, "event">, object: Record<string, unknown> | null): TriggerScope {
  const fields = run.event.fields ?? {};
  if (run.event.type === SCHEDULE_RUN) return { event: {}, object, schedule: fields };
  if (run.event.type === BUTTON_RUN) return { event: {}, object, button: fields };
  return { event: fields, object };
}

async function loadObject(h: HostCore, db: AnyPgDatabase, tenant: HostTenant, run: RunRow): Promise<Record<string, unknown> | null> {
  const ref = parseRef(run.event.subject);
  if (!ref || ref.app !== h.app) return null;
  return h.o.loadObject({ db, tenant, ruleId: run.ruleId, ref });
}

export type RunOutcome = Final["state"] | "gone";

/** Executes one claimed run to its next state. Never throws for a rule's own problems (they are its outcome). */
export async function executeRun(h: HostCore, runId: string, tenantId: string): Promise<RunOutcome> {
  const db = h.db();
  const now = () => h.now();
  const [raw] = await db.select().from(h.runs.table).where(and(h.runScope(tenantId), eq(h.uc("id"), runId))).limit(1);
  if (!raw) return "gone";
  const run = h.toRun(raw);
  const tenant = await h.tenant(db, tenantId);
  if (!tenant || !tenant.operational) {
    // Status changed after the claim: put it back, it waits with the company's other work.
    await db.update(h.runs.table).set({ state: "pending", lockedUntil: null } as never).where(eq(h.uc("id"), run.id));
    return "pending";
  }
  const [ruleRaw] = await db.select().from(h.rules.table).where(and(h.ruleScope(tenantId), eq(h.rc("id"), run.ruleId))).limit(1);
  if (!ruleRaw) return "gone";
  const rule = h.toRule(ruleRaw);
  if (!rule.enabled) {
    await settle(h, tenant, run, { state: "skipped", reason: "rule_disabled" }, now());
    return "skipped";
  }
  if (run.startedAt && now().getTime() - run.startedAt.getTime() > EXPIRE_AFTER_MS) {
    await settle(h, tenant, run, { state: "failed", reason: "expired", error: run.error ?? String(h.texts.reasons.expired) }, now());
    return "failed";
  }

  const def: RuleDefinition = toDefinition(rule);
  const usesOtherApps = def.steps.some((s) => appOfAction(s.action) !== h.app && !isBuiltin(s.action));
  const env: AutomationEnv = await h.environment(db, tenant, rule.parentId, { withCatalog: usesOtherApps });
  const retry = async (reason: string, error: string): Promise<Final["state"]> => {
    const state = retryOrFail(run.attempts, h.limits.maxAttempts);
    await settle(h, tenant, run, { state, reason: state === "failed" ? "retries_exhausted" : reason, error }, now());
    return state;
  };
  if (usesOtherApps && env.catalogFailed) return retry("catalog_unavailable", h.texts.runErrors.catalogUnavailable);

  const { issues } = validateRule(def, env);
  const scriptProblems = scriptIssues(h, tenant, def);
  if (issues.length > 0 || scriptProblems.length > 0) {
    const text = [issuesSummary(h.texts, issues, env), ...scriptProblems.slice(0, 3).map((i) => i.message)].filter(Boolean).join("; ");
    await settle(h, tenant, run, { state: "failed", reason: "rule_invalid", error: h.texts.runErrors.ruleInvalid(text) }, now());
    return "failed";
  }

  let snapshot = run.snapshot as { object: Record<string, unknown> | null } | null;
  if (!snapshot) {
    try {
      snapshot = { object: await loadObject(h, db, tenant, run) };
    } catch (e) {
      h.log.error(`[automations] run ${run.id}: loading its object failed: ${e instanceof Error ? e.message : String(e)}`);
      return retry("unexpected", h.texts.runErrors.unexpected);
    }
    await db.update(h.runs.table).set({ snapshot } as never).where(eq(h.uc("id"), run.id));
  }

  const appNameOf = (a: string) => env.actions.find((x) => x.name === a)?.appName;
  const scriptLogs = new Map<number, string[]>();
  let scriptCapped: number | null = null;
  let result;
  try {
    result = await executeRule(def, triggerScopeOf(run, snapshot.object), {
      timeZone: tenant.timeZone,
      inputSchema: (a) => env.actions.find((x) => x.name === a)?.input,
      invoke: (call) =>
        invokeStep(h, call.action, call.input, {
          tenant,
          ruleId: rule.id,
          ruleName: rule.name,
          runId: run.id,
          causation: run.causation,
          idempotencyKey: stepIdempotencyKey(run.id, call.index, { generation: run.retryGeneration, fromStep: run.retryFromStep }),
          apiBase: env.apiBases[appOfAction(call.action)],
          declaredSource: typeof def.steps[call.index]?.input.source === "string" ? (def.steps[call.index]!.input.source as string) : undefined,
          onScript: ({ logs, rateLimited }) => {
            if (logs.length > 0) scriptLogs.set(call.index, logs);
            if (rateLimited) scriptCapped = call.index;
          },
        }),
    });
  } catch (e) {
    h.log.error(`[automations] run ${run.id} crashed: ${e instanceof Error ? e.message : String(e)}`);
    return retry("unexpected", h.texts.runErrors.unexpected);
  }

  // Script logs go into the step records (StepRecord.logs, shown in the run log and the run resource).
  for (const st of result.steps as Array<StepRecord & { logs?: string[] }>) {
    const logs = scriptLogs.get(st.index);
    if (logs) st.logs = logs;
  }
  switch (result.outcome) {
    case "skipped": {
      const stopped = result.stoppedAtStep;
      const reason =
        stopped !== undefined
          ? stopped === scriptCapped
            ? `script_rate_limited:${stopped + 1}`
            : `nothing_found:${stopped + 1}`
          : `conditions_not_met:${result.failedCondition + 1}`;
      await settle(h, tenant, run, { state: "skipped", reason, steps: result.steps }, now());
      return "skipped";
    }
    case "succeeded":
      await settle(h, tenant, run, { state: "succeeded", steps: result.steps }, now());
      return "succeeded";
    case "failed": {
      const error = failedStepError(h.texts, h.app, result.steps, appNameOf);
      await settle(h, tenant, run, { state: "failed", reason: result.steps[result.failedStep]?.error ?? "failed", error, steps: result.steps }, now());
      return "failed";
    }
    case "retry": {
      const error = failedStepError(h.texts, h.app, result.steps, appNameOf);
      const state = retryOrFail(run.attempts, h.limits.maxAttempts);
      await settle(h, tenant, run, { state, reason: state === "failed" ? "retries_exhausted" : "retrying", error, steps: result.steps }, now());
      return state;
    }
  }
}

/** One pass: fire due schedules, then claim and execute due runs. Returns how many runs were handled. */
export async function processDueRuns(h: HostCore, opts: RunnerOptions = {}): Promise<number> {
  if (h.hasSchedule) {
    try {
      await fireDueSchedules(h, opts);
    } catch (e) {
      h.log.error(`[automations] schedule pass failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const claimed = await claimDueRuns(h, opts);
  for (const c of claimed) {
    try {
      await executeRun(h, c.id, c.tenantId);
    } catch (e) {
      // Infrastructure trouble (database): the lease expires and the run is taken over later.
      h.log.error(`[automations] run ${c.id} not settled: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return claimed.length;
}

/** Worker loop: polls every 2 s while idle, at once while there is work. */
export async function runLoop(h: HostCore, opts: RunnerOptions & { signal: AbortSignal; pollMs?: number }): Promise<void> {
  while (!opts.signal.aborted) {
    let handled = 0;
    try {
      handled = await processDueRuns(h, opts);
    } catch (e) {
      h.log.error(`[automations] runner pass failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (handled === 0) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, opts.pollMs ?? POLL_MS);
        opts.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      });
    }
  }
}
