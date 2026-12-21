/**
 * The script step (`mikroapps.script.run`, src/automations/script) in the shared runner, and usage counting.
 *
 * - Feature flag / kill switch: `scripts(tenant)` is read on EVERY use (environment, save, before each run, each
 *   invocation). Disabled → the step is not offered, a save is refused, a run fails visibly (not retried).
 * - The invocation gets the step's source AS SAVED (`declaredSource`), so a placeholder can never reach the code.
 * - Per-company caps (per process – each worker instance counts its own):
 *   `perTenantConcurrent` (default 2): one more script of the company while that many run → a RETRYABLE failure
 *   (`script_busy`) – the run backs off and tries again;
 *   `perTenantHourly` (default 600): above it the run ends as SKIPPED with reason `script_rate_limited:<step>` (no
 *   point retrying within the hour; the next trigger runs normally).
 * - Usage (`usage.count`): `{app}.automation_runs` once per final run outcome (in the settling transaction),
 *   `{app}.script_runs` once per script invocation. Fail-safe: counting never breaks a run.
 */
import { scriptEditingAllowed, scriptsEnabled, scriptStepIssues, scriptStepsChanged, builtinScriptStep, SCRIPT_ACTION, validateScript, type ScriptsConfig } from "../../automations/script";
import type { InvokeResult, RuleDefinition } from "../../automations";
import { globalSingleton } from "../cross-graph";
import type { AnyPgDatabase } from "../db";
import type { HostCore, HostTenant } from "./core";
import type { IssueMessage } from "./messages";

export { SCRIPT_ACTION };

export const SCRIPT_CAP_DEFAULTS = { perTenantConcurrent: 2, perTenantHourly: 600 } as const;

interface CapState {
  running: number;
  starts: number[];
}

const caps = globalSingleton("automations.scriptCaps", () => new Map<string, CapState>());

/** Test hook: forget the per-company counters. */
export function resetScriptCaps(): void {
  caps.clear();
}

export const scriptsConfigOf = (h: HostCore, tenant: HostTenant): ScriptsConfig | null => {
  try {
    return h.o.scripts?.(tenant) ?? null;
  } catch {
    return null;
  }
};

/** Counts usage without ever throwing. */
export async function countUsage(h: HostCore, db: AnyPgDatabase, tenantId: string, metric: "automation_runs" | "script_runs", n = 1): Promise<void> {
  if (!h.o.usage) return;
  try {
    await h.o.usage.count(db, tenantId, `${h.app}.${metric}`, n);
  } catch (e) {
    h.log.warn(`[automations] usage ${metric} not counted: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface ScriptCall {
  tenant: HostTenant;
  input: Record<string, unknown>;
  declaredSource: string | undefined;
  now: Date;
}

export type ScriptOutcome = { result: InvokeResult; logs: string[]; rateLimited: boolean };

export async function invokeScript(h: HostCore, call: ScriptCall): Promise<ScriptOutcome> {
  const config = scriptsConfigOf(h, call.tenant);
  if (!scriptsEnabled(config)) {
    const r = await builtinScriptStep.invoke(call.input, { timezone: call.tenant.timeZone, config });
    return { result: { ...r, retryable: false } as InvokeResult, logs: r.logs, rateLimited: false };
  }
  const limits = { ...SCRIPT_CAP_DEFAULTS, ...h.o.scriptLimits };
  const t = call.now.getTime();
  const st = caps.get(call.tenant.id) ?? { running: 0, starts: [] };
  caps.set(call.tenant.id, st);
  st.starts = st.starts.filter((s) => s > t - 3600_000);
  if (st.starts.length >= limits.perTenantHourly) {
    return { result: { ok: true, status: 200, output: null, replayed: false, stop: true }, logs: [], rateLimited: true };
  }
  if (st.running >= limits.perTenantConcurrent) {
    return { result: { ok: false, retryable: true, status: null, error: "script_busy", message: "too many scripts of this company are running", userMessage: h.texts.runErrors.scriptBusy }, logs: [], rateLimited: false };
  }
  st.running += 1;
  st.starts.push(t);
  try {
    await countUsage(h, h.db(), call.tenant.id, "script_runs");
    const r = await builtinScriptStep.invoke(call.input, {
      timezone: call.tenant.timeZone,
      config,
      ...(call.declaredSource !== undefined ? { declaredSource: call.declaredSource } : {}),
      now: call.now,
      ...(h.o.scriptPool ? { pool: h.o.scriptPool } : {}),
    });
    const { logs, durationMs: _d, ...result } = r;
    return { result: result as InvokeResult, logs, rateLimited: false };
  } finally {
    st.running -= 1;
  }
}

/** Synchronous script issues of a definition (as saved) – before every run and at save time. */
export function scriptIssues(h: HostCore, tenant: HostTenant, def: Pick<RuleDefinition, "steps">): IssueMessage[] {
  if (!def.steps.some((s) => s.action === SCRIPT_ACTION)) return [];
  return scriptStepIssues(def, scriptsConfigOf(h, tenant)).map((i) => ({ path: i.path, message: i.message }));
}

/**
 * Save-time script checks: the synchronous issues, the sandbox syntax check, and who may change script code
 * (`scriptEditingAllowed`: the owner only; company-level principals act as the owner – §3.9).
 */
export async function scriptSaveCheck(
  h: HostCore,
  tenant: HostTenant,
  before: Pick<RuleDefinition, "steps"> | null,
  after: Pick<RuleDefinition, "steps">,
  role: string | null,
): Promise<{ issues: IssueMessage[]; forbidden: boolean }> {
  const changed = scriptStepsChanged(before, after);
  const hasScripts = after.steps.some((s) => s.action === SCRIPT_ACTION);
  if (!changed && !hasScripts) return { issues: [], forbidden: false };
  const config = scriptsConfigOf(h, tenant);
  if (changed && !scriptEditingAllowed({ config, role: role ?? "owner" }) && scriptsEnabled(config)) {
    return { issues: [{ path: "/steps", message: h.texts.runErrors.scriptsOwnerOnly }], forbidden: true };
  }
  const issues = scriptIssues(h, tenant, after);
  if (issues.length > 0 || !changed) return { issues, forbidden: false };
  for (const [i, s] of after.steps.entries()) {
    if (s.action !== SCRIPT_ACTION) continue;
    const v = await validateScript(s.input.source, { limits: config?.limits, ...(h.o.scriptPool ? { pool: h.o.scriptPool } : {}) });
    if (!v.ok) for (const issue of v.issues) issues.push({ path: `/steps/${i}/input/source`, message: issue.message });
  }
  return { issues, forbidden: false };
}
