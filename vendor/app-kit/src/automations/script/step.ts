/**
 * The script as a step of an automation rule – a built-in step under the reserved app key `mikroapps`, like
 * `mikroapps.link.create`, so the rule format (version 1) does not change:
 *
 *   { "id": "cena", "action": "mikroapps.script.run",
 *     "input": {
 *       "acknowledgedScript": true,
 *       "source": "const c = { osobowy: 15000, dostawczy: 22000 }; return { priceGrosze: c[input.pojazd] };",
 *       "input": { "pojazd": "{{object.customFields.pojazd}}" } } }
 *
 * Later steps read the result as `{{steps.cena.priceGrosze}}`.
 *
 * - `acknowledgedScript: true` lives INSIDE `input` (the step object is strict in v1); the input schema requires it
 *   (`const: true`), so a rule written without it fails validation.
 * - `source` must not contain `{{`: the engine renders every string of a step input, and a placeholder in code would
 *   splice company data (a customer's note…) into the program – code injection. `scriptStepIssues` refuses it; the
 *   host must run it at save time AND before every run (the engine validates rules before each run anyway).
 * - Feature flag: the step exists only when the app enables scripts (`ScriptsConfig.enabled`); editing script steps
 *   is for the company's owner only (`scriptEditingAllowed`, `scriptStepsChanged`).
 * - Calling other apps' actions from a script is deliberately NOT possible: a rule does that with ordinary steps
 *   before (data in via `input`) and after (data out via `{{steps.<id>.…}}`).
 */
import type { InvokeResult } from "../engine";
import type { JsonSchema } from "../json-schema";
import type { ActionInfo } from "../validate";
import { resolveLimits, type ScriptLimits } from "./limits";
import { runScript, type ScriptRunResult } from "./run";
import type { ScriptPool } from "./pool";
import { screenScript } from "./screen";
import { scriptTexts, type ScriptErrorCode } from "./texts";

export const SCRIPT_APP = "mikroapps";
export const SCRIPT_ACTION = "mikroapps.script.run";

/** The app's switch: `scripts: { enabled, limits }`. `enabled` may be a function – a runtime kill switch. */
export interface ScriptsConfig {
  enabled: boolean | (() => boolean);
  /** App-wide overrides of the defaults (clamped to the maxima). */
  limits?: Partial<ScriptLimits>;
}

export function scriptsEnabled(config: ScriptsConfig | null | undefined): boolean {
  if (!config) return false;
  try {
    return typeof config.enabled === "function" ? config.enabled() === true : config.enabled === true;
  } catch {
    return false;
  }
}

/** Only the company's owner may add or change script steps (and only when the app enables scripts). */
export function scriptEditingAllowed(p: { config: ScriptsConfig | null | undefined; role: string | null | undefined }): boolean {
  return scriptsEnabled(p.config) && p.role === "owner";
}

export interface ScriptStepInput {
  acknowledgedScript: true;
  source: string;
  input?: unknown;
}

/** JSON Schema of the step input (Polish titles), for the editor's form and the engine's input validation. */
export function scriptStepInputSchema(limits?: Partial<ScriptLimits>): JsonSchema {
  const l = resolveLimits(limits);
  const s = scriptTexts.step;
  return {
    type: "object",
    properties: {
      acknowledgedScript: { const: true, type: "boolean", title: s.acknowledged, description: s.acknowledgedHint },
      source: { type: "string", minLength: 1, maxLength: l.sourceBytes, title: s.source, description: s.sourceHint, "x-mikroapps-widget": "code", "x-mikroapps-template": false },
      input: { title: s.input, description: s.inputHint },
    },
    required: ["acknowledgedScript", "source"],
    additionalProperties: false,
  };
}

/** The built-in action as the rule environment lists it (output shape unknown → any `steps.<id>.…` path allowed). */
export function scriptActionInfo(config?: ScriptsConfig | null): ActionInfo {
  return {
    name: SCRIPT_ACTION,
    app: SCRIPT_APP,
    appName: scriptTexts.appName,
    title: scriptTexts.step.title,
    description: scriptTexts.step.description,
    effect: "write",
    input: scriptStepInputSchema(config?.limits),
    output: null,
  };
}

/** `[scriptActionInfo]` when scripts are enabled, `[]` otherwise – append to the app's built-in actions. */
export function builtinScriptActions(config: ScriptsConfig | null | undefined): ActionInfo[] {
  return scriptsEnabled(config) ? [scriptActionInfo(config)] : [];
}

export const isScriptStep = (step: { action?: unknown }) => step.action === SCRIPT_ACTION;

export interface ScriptStepIssue {
  /** JSON Pointer into the rule definition. */
  path: string;
  code: ScriptErrorCode;
  /** Polish. */
  message: string;
  line?: number;
}

/**
 * Script-specific checks of a rule definition (UNRENDERED – as saved), synchronous: scripts enabled, acknowledgement,
 * source type / size, no `{{` in the source, the static screen. Run at save time next to `validateRule`, and before
 * every run. The syntax check needs the sandbox: `validateScript` (async) at save time.
 */
export function scriptStepIssues(def: { steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }> }, config: ScriptsConfig | null | undefined): ScriptStepIssue[] {
  const issues: ScriptStepIssue[] = [];
  def.steps.forEach((step, i) => {
    if (!isScriptStep(step)) return;
    const base = `/steps/${i}/input`;
    if (!scriptsEnabled(config)) {
      issues.push({ path: `/steps/${i}/action`, code: "disabled", message: scriptTexts.failure.disabled() });
      return;
    }
    const input = step.input ?? {};
    if (input.acknowledgedScript !== true) issues.push({ path: `${base}/acknowledgedScript`, code: "not_acknowledged", message: scriptTexts.failure.not_acknowledged() });
    for (const issue of screenScript(input.source, config?.limits)) issues.push({ path: `${base}/source`, ...issue });
  });
  return issues;
}

const scriptStepsOf = (def: { steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }> } | null | undefined) =>
  JSON.stringify((def?.steps ?? []).filter(isScriptStep).map((s) => [s.input?.source ?? null, s.input?.acknowledgedScript ?? null]));

/**
 * Whether a save adds, removes or changes script code (`before` null = a new rule). A person who is not the owner
 * may still edit the rest of a rule that contains scripts, but not this – check `scriptEditingAllowed` when true.
 * (The script's `input` mapping is data plumbing, not code: changing it does not count.)
 */
export function scriptStepsChanged(
  before: { steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }> } | null | undefined,
  after: { steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }> },
): boolean {
  return scriptStepsOf(before) !== scriptStepsOf(after);
}

export interface ScriptInvokeContext {
  /** The company's time zone (the tenant's `timezone`). */
  timezone: string;
  config: ScriptsConfig | null | undefined;
  /**
   * The step's source AS SAVED (unrendered), when the host has it: a rendered source that differs from it means a
   * placeholder reached the code – refused.
   */
  declaredSource?: string;
  now?: Date;
  pool?: ScriptPool;
}

export type ScriptInvokeResult = InvokeResult & { logs: string[]; durationMs?: number };

function invokeFailure(code: ScriptErrorCode, userMessage: string, retryable = false, logs: string[] = []): ScriptInvokeResult {
  return { ok: false, retryable, status: null, error: `script_${code}`, message: `script step failed: ${code}`, userMessage, logs };
}

/** Maps a run to the engine's `InvokeResult` (+ `logs` for the run log). */
export function toInvokeResult(r: ScriptRunResult): ScriptInvokeResult {
  if (r.ok) return { ok: true, status: 200, output: r.output, replayed: false, logs: r.logs, durationMs: r.durationMs };
  return { ok: false, retryable: r.retryable, status: null, error: `script_${r.code}`, message: r.message, userMessage: r.userMessage, logs: r.logs, durationMs: r.durationMs };
}

/**
 * The built-in step in the shape of the app's built-ins (Bookworks `server/automations/builtin.ts`): `info` for the
 * environment's action list, `invoke` for the runner. A pure computation – retrying it is harmless.
 */
export const builtinScriptStep = {
  name: SCRIPT_ACTION,
  app: SCRIPT_APP,
  info: scriptActionInfo,
  actions: builtinScriptActions,
  async invoke(input: Record<string, unknown>, ctx: ScriptInvokeContext): Promise<ScriptInvokeResult> {
    if (!scriptsEnabled(ctx.config)) return invokeFailure("disabled", scriptTexts.failure.disabled());
    if (input.acknowledgedScript !== true) return invokeFailure("not_acknowledged", scriptTexts.failure.not_acknowledged());
    if (typeof input.source !== "string") return invokeFailure("syntax_error", scriptTexts.failure.syntax_error("kod skryptu musi być tekstem"));
    if (input.source.includes("{{") || (ctx.declaredSource !== undefined && ctx.declaredSource !== input.source)) {
      return invokeFailure("template_in_source", scriptTexts.failure.template_in_source());
    }
    const r = await runScript({
      source: input.source,
      input: input.input ?? null,
      timezone: ctx.timezone,
      limits: ctx.config?.limits,
      ...(ctx.now ? { now: ctx.now } : {}),
      ...(ctx.pool ? { pool: ctx.pool } : {}),
    });
    return toInvokeResult(r);
  },
} as const;
