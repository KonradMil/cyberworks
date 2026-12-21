/**
 * Running one rule for one trigger (pure orchestration – the hosting app supplies the I/O):
 *
 *   conditions → for each step in order: render input → validate against the action's input schema → invoke
 *
 * The first failing step stops the run; later steps are `not_run`. A step's invocation carries a deterministic
 * idempotency key (supplied by the host from run id + step index), so a retried run re-sends exactly the same calls
 * and the targets replay completed ones instead of repeating them (contract §3.5).
 *
 * Failures are `retryable` (transient: 5xx, 429, network, a request still in progress) or not (4xx, invalid input,
 * unavailable action); the host decides about retries and auto-disabling from that.
 */
import { firstFailingCondition } from "./conditions";
import type { RuleDefinition } from "./definition";
import { validateJsonSchema, type JsonSchema, type SchemaIssue } from "./json-schema";
import { render } from "./template";

export interface TriggerScope {
  /** Fields of the triggering event (`data.fields`). */
  event: Record<string, unknown>;
  /** The trigger's object as the platform API returns it at company level; null = not found / none. */
  object: Record<string, unknown> | null;
  /** A schedule trigger's firing (`schedule.*`: plannedAt, date, time, weekday); absent for other kinds. */
  schedule?: Record<string, unknown>;
  /** A button trigger's press (`button.*`: pressedAt, pressedBy); absent for other kinds. */
  button?: Record<string, unknown>;
}

export type InvokeResult =
  | {
      ok: true;
      status: number;
      output: unknown;
      replayed: boolean;
      /**
       * The step asks to end the run here as SKIPPED (later steps not run) – e.g. "Znajdź powiązany obiekt" found
       * nothing and its option says to skip the rest of the rule.
       */
      stop?: boolean;
    }
  | {
      ok: false;
      retryable: boolean;
      /** HTTP status of the target, or null for a local / transport failure. */
      status: number | null;
      /** Machine code: the contract error (`validation_failed`, `conflict`…) or a local one (`transport`, `unavailable`). */
      error: string;
      message: string;
      /** The target's `userMessage` (contract §3.6): one sentence for the person, shown instead of codes. */
      userMessage?: string;
      details?: Array<{ path: string; message: string }>;
    };

export interface StepCall {
  index: number;
  id: string;
  action: string;
  input: Record<string, unknown>;
}

export interface StepRecord {
  index: number;
  id: string;
  action: string;
  status: "succeeded" | "failed" | "not_run";
  /** Rendered input (what was sent). */
  input?: unknown;
  /** Placeholders that had no value. */
  missing?: string[];
  httpStatus?: number | null;
  replayed?: boolean;
  /** Envelope of the returned object (`ref`, `id`, `type`, `url`) – never the whole object. */
  output?: Record<string, unknown> | null;
  error?: string;
  message?: string;
  /** The target's `userMessage` (Polish, for the person), when it sent one. */
  userMessage?: string;
  details?: Array<{ path: string; message: string }>;
  durationMs?: number;
}

export type RunResult =
  /** `failedCondition` -1 with `stoppedAtStep`: a step ended the run (InvokeResult `stop`). */
  | { outcome: "skipped"; failedCondition: number; steps: StepRecord[]; stoppedAtStep?: number }
  | { outcome: "succeeded"; steps: StepRecord[] }
  | { outcome: "failed" | "retry"; steps: StepRecord[]; failedStep: number };

export interface ExecuteOptions {
  timeZone: string;
  /** The action's input JSON Schema; undefined = unknown action (the step fails). */
  inputSchema(action: string): JsonSchema | undefined;
  invoke(call: StepCall): Promise<InvokeResult>;
  /** Monotonic-enough clock for durations (tests). */
  now?: () => number;
}

const ENVELOPE = ["ref", "type", "id", "url"] as const;

export function envelopeOf(output: unknown): Record<string, unknown> | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const o = output as Record<string, unknown>;
  const env = Object.fromEntries(ENVELOPE.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  return Object.keys(env).length > 0 ? env : null;
}

export function schemaIssueMessage(i: SchemaIssue): string {
  const p = i.params ?? {};
  switch (i.code) {
    case "required":
      return "required";
    case "unknown_property":
      return "unknown property";
    case "type":
      return `expected ${(p.expected as string[] | undefined)?.join(" | ") ?? "another type"}`;
    case "enum":
    case "const":
      return `expected one of ${JSON.stringify(p.allowed)}`;
    case "too_short":
      return `too short (min ${String(p.min)})`;
    case "too_long":
      return `too long (max ${String(p.max)})`;
    case "too_small":
      return `too small (min ${String(p.min)})`;
    case "too_big":
      return `too big (max ${String(p.max)})`;
    case "format":
      return `expected format ${String(p.format)}`;
    case "pattern":
      return "does not match the expected pattern";
  }
}

export function scopeOf(t: TriggerScope, steps: Record<string, unknown> = {}): Record<string, unknown> {
  return { event: t.event, object: t.object ?? {}, steps, ...(t.schedule ? { schedule: t.schedule } : {}), ...(t.button ? { button: t.button } : {}) };
}

export async function executeRule(def: RuleDefinition, trigger: TriggerScope, opts: ExecuteOptions): Promise<RunResult> {
  const now = opts.now ?? Date.now;
  const outputs: Record<string, unknown> = {};
  const failedCondition = firstFailingCondition(def.conditions, scopeOf(trigger));
  if (failedCondition >= 0) {
    return { outcome: "skipped", failedCondition, steps: def.steps.map((s, index) => ({ index, id: s.id, action: s.action, status: "not_run" })) };
  }

  const records: StepRecord[] = [];
  for (const [index, step] of def.steps.entries()) {
    const started = now();
    const { value, missing } = render(step.input, scopeOf(trigger, outputs), { timeZone: opts.timeZone });
    const input = value as Record<string, unknown>;
    const rec: StepRecord = { index, id: step.id, action: step.action, status: "failed", input, ...(missing.length ? { missing } : {}) };
    records.push(rec);

    const schema = opts.inputSchema(step.action);
    let result: InvokeResult;
    if (schema === undefined) {
      result = { ok: false, retryable: false, status: null, error: "unknown_action", message: `action ${step.action} is not available` };
    } else {
      const issues = validateJsonSchema(schema, input);
      result =
        issues.length > 0
          ? {
              ok: false,
              retryable: false,
              status: null,
              error: "input_invalid",
              message: "the rendered input does not match the action's input schema",
              details: issues.map((i) => ({ path: i.path, message: schemaIssueMessage(i) })),
            }
          : await opts.invoke({ index, id: step.id, action: step.action, input });
    }
    rec.durationMs = Math.max(0, now() - started);
    if (result.ok) {
      rec.status = "succeeded";
      rec.httpStatus = result.status;
      rec.replayed = result.replayed;
      rec.output = envelopeOf(result.output);
      outputs[step.id] = result.output ?? null;
      if (result.stop) {
        for (const [j, rest] of def.steps.slice(index + 1).entries()) {
          records.push({ index: index + 1 + j, id: rest.id, action: rest.action, status: "not_run" });
        }
        return { outcome: "skipped", failedCondition: -1, stoppedAtStep: index, steps: records };
      }
      continue;
    }
    Object.assign(rec, {
      httpStatus: result.status,
      error: result.error,
      message: result.message,
      ...(result.userMessage ? { userMessage: result.userMessage } : {}),
      ...(result.details ? { details: result.details } : {}),
    });
    for (const [j, rest] of def.steps.slice(index + 1).entries()) {
      records.push({ index: index + 1 + j, id: rest.id, action: rest.action, status: "not_run" });
    }
    return { outcome: result.retryable ? "retry" : "failed", steps: records, failedStep: index };
  }
  return { outcome: "succeeded", steps: records };
}

// --- dry run -----------------------------------------------------------------------------------------------------

export interface PreviewStep {
  index: number;
  id: string;
  action: string;
  input: unknown;
  /** Placeholders without a value in this event (outputs of earlier steps are not known without running them). */
  missing: string[];
  /** Placeholders that read outputs of earlier steps – known only when the rule really runs. */
  fromSteps: string[];
  issues: Array<{ path: string; message: string }>;
}

export interface Preview {
  conditions: Array<{ index: number; holds: boolean }>;
  matches: boolean;
  steps: PreviewStep[];
}

/** Evaluates the conditions and renders every step's input for one trigger WITHOUT invoking anything. */
export function previewRule(def: RuleDefinition, trigger: TriggerScope, opts: Pick<ExecuteOptions, "timeZone" | "inputSchema">): Preview {
  const scope = scopeOf(trigger);
  const failing = new Set(def.conditions.map((c, i) => (firstFailingCondition([c], scope) === 0 ? i : -1)).filter((i) => i >= 0));
  const steps = def.steps.map((step, index) => {
    const { value, missing } = render(step.input, scope, { timeZone: opts.timeZone });
    const fromSteps = missing.filter((m) => m.startsWith("steps."));
    const schema = opts.inputSchema(step.action);
    // Values that come from earlier steps are unknown here: check the rest only.
    const issues = schema
      ? validateJsonSchema(schema, value)
          .filter((i) => !(fromSteps.length > 0 && (i.code === "type" || i.code === "format" || i.code === "pattern")))
          .map((i) => ({ path: i.path, message: schemaIssueMessage(i) }))
      : [{ path: "", message: "unknown action" }];
    return { index, id: step.id, action: step.action, input: value, missing: missing.filter((m) => !m.startsWith("steps.")), fromSteps, issues };
  });
  return { conditions: def.conditions.map((_, index) => ({ index, holds: !failing.has(index) })), matches: failing.size === 0, steps };
}
