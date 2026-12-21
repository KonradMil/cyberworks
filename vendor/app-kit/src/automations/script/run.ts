/**
 * `runScript` and `validateScript` (server only): the host side of the sandbox.
 *
 *   runScript({ source, input, timezone, limits })
 *     → { ok: true, output, logs, durationMs }
 *     | { ok: false, code, userMessage, message, retryable, logs, durationMs }
 *
 * It never throws for anything the script does: every limit, error and escape attempt becomes `ok: false` with a
 * Polish `userMessage` naming the limit. `retryable` is true only for host conditions (`busy`, `internal`), never for
 * a script that failed on its own – re-running the same pure computation would fail the same way.
 */
import { globalSingleton, setGlobalSingleton } from "../../platform/cross-graph";
import { decodeOutput, encodeInput, type JsonValue } from "./json";
import { resolveLimits, utf8Length, type ScriptLimits } from "./limits";
import { ScriptPool, type ScriptPoolOptions, type WorkerReply } from "./pool";
import { screenScript, toModuleSource, type ScriptIssue } from "./screen";
import { scriptTexts, type ScriptErrorCode } from "./texts";

export interface RunScriptParams {
  /** Function body or `export default async function (input, ctx) { … }` module. */
  source: string;
  /** Any JSON value (the rule's rendered `input`). */
  input: unknown;
  /** IANA time zone of the company (`Europe/Warsaw`) for `ctx.date`. */
  timezone: string;
  /** Overrides of the defaults, clamped to the maxima (limits.ts). */
  limits?: Partial<ScriptLimits>;
  /** What the script sees as `ctx.now` (default: the current time). */
  now?: Date;
  /** Pool to run in (default: the process-wide pool, see `scriptPool()`). */
  pool?: ScriptPool;
}

export type ScriptRunResult =
  | { ok: true; output: JsonValue; logs: string[]; durationMs: number }
  | {
      ok: false;
      code: ScriptErrorCode;
      /** Polish, one or two sentences for the person; names the limit that was hit. */
      userMessage: string;
      /** Technical detail for the run log (English / engine text). */
      message: string;
      /** True only for host conditions (pool busy, sandbox crash) – a later attempt may succeed. */
      retryable: boolean;
      logs: string[];
      durationMs: number;
    };

const POOL_KEY = "automations.script.pool";

/** The process-wide pool (cross-graph singleton). Options apply when it is first created. */
export function scriptPool(options?: ScriptPoolOptions): ScriptPool {
  return globalSingleton(POOL_KEY, () => new ScriptPool(options));
}

/** Replaces the process-wide pool (closing the old one) – e.g. to apply new pool options. */
export async function resetScriptPool(options?: ScriptPoolOptions): Promise<ScriptPool> {
  const old = globalSingleton<ScriptPool | undefined>(POOL_KEY, () => undefined);
  setGlobalSingleton(POOL_KEY, undefined);
  if (old) await old.close();
  return scriptPool(options);
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function failure(code: ScriptErrorCode, l: ScriptLimits, detail: string | null, logs: string[], durationMs: number): ScriptRunResult {
  const t = scriptTexts.failure;
  const d = detail ?? "";
  let userMessage: string;
  switch (code) {
    case "source_limit":
    case "time_limit":
    case "memory_limit":
      userMessage = t[code](l);
      break;
    case "input_limit":
    case "output_limit":
      userMessage = t[code](l, d === "depth" ? "depth" : "size");
      break;
    case "syntax_error":
    case "input_invalid":
    case "output_invalid":
    case "script_error":
    case "forbidden":
      userMessage = t[code](d);
      break;
    case "timezone_invalid":
      userMessage = t.timezone_invalid(d);
      break;
    default:
      userMessage = (t[code] as () => string)();
  }
  return {
    ok: false,
    code,
    userMessage,
    message: `script ${code}${d ? `: ${d}` : ""}`,
    retryable: code === "busy" || code === "internal",
    logs,
    durationMs,
  };
}

const KNOWN: ReadonlySet<string> = new Set<ScriptErrorCode>([
  "syntax_error",
  "no_default",
  "input_invalid",
  "time_limit",
  "memory_limit",
  "stack_limit",
  "output_limit",
  "output_invalid",
  "no_result",
  "script_error",
  "busy",
  "internal",
]);

function logsOf(r: WorkerReply): string[] {
  const logs = Array.isArray(r.logs) ? r.logs.filter((x): x is string => typeof x === "string") : [];
  if (r.logDropped && r.logDropped > 0) logs.push(scriptTexts.log.truncated(r.logDropped));
  return logs;
}

export async function runScript(params: RunScriptParams): Promise<ScriptRunResult> {
  const started = Date.now();
  const l = resolveLimits(params.limits);
  const elapsed = () => Date.now() - started;
  if (typeof params.source !== "string") return failure("syntax_error", l, "kod skryptu musi być tekstem", [], elapsed());
  if (utf8Length(params.source) > l.sourceBytes) return failure("source_limit", l, null, [], elapsed());
  if (!isValidTimeZone(params.timezone)) return failure("timezone_invalid", l, String(params.timezone).slice(0, 64), [], elapsed());
  const enc = encodeInput(params.input === undefined ? null : params.input, { maxBytes: l.inputBytes, maxDepth: l.depth });
  if (!enc.ok) {
    return enc.error.kind === "invalid" ? failure("input_invalid", l, enc.error.detail, [], elapsed()) : failure("input_limit", l, enc.error.kind, [], elapsed());
  }
  const pool = params.pool ?? scriptPool();
  const reply = await pool.submit({
    kind: "run",
    source: toModuleSource(params.source),
    inputJson: enc.json,
    timezone: params.timezone,
    now: (params.now ?? new Date()).toISOString(),
    limits: l,
  });
  const logs = logsOf(reply);
  if (!reply.ok) {
    const code = (KNOWN.has(reply.code) ? reply.code : "internal") as ScriptErrorCode;
    return failure(code, l, reply.detail, logs, elapsed());
  }
  const out = decodeOutput(reply.outputJson, { maxBytes: l.outputBytes, maxDepth: l.depth });
  if (!out.ok) {
    return out.error.kind === "invalid" ? failure("output_invalid", l, out.error.detail, logs, elapsed()) : failure("output_limit", l, out.error.kind, logs, elapsed());
  }
  return { ok: true, output: out.value, logs, durationMs: elapsed() };
}

export type ScriptValidation = { ok: true } | { ok: false; issues: ScriptIssue[] };

/**
 * Save-time validation: size, `{{`, the static screen (screen.ts) and a syntax check by compiling the module INSIDE
 * the sandbox (never on the host). Does not run the script.
 */
export async function validateScript(source: unknown, opts: { limits?: Partial<ScriptLimits>; pool?: ScriptPool } = {}): Promise<ScriptValidation> {
  const l = resolveLimits(opts.limits);
  const issues = screenScript(source, l);
  if (typeof source !== "string" || issues.some((i) => i.code === "source_limit")) return { ok: false, issues };
  const reply = await (opts.pool ?? scriptPool()).submit({
    kind: "check",
    source: toModuleSource(source),
    inputJson: "null",
    timezone: "UTC",
    now: new Date().toISOString(),
    limits: { ...l, timeMs: Math.min(l.timeMs, 1000) },
  });
  if (!reply.ok) {
    if (reply.code === "syntax_error") issues.push({ code: "syntax_error", message: scriptTexts.failure.syntax_error(reply.detail ?? "") });
    else issues.push({ code: reply.code === "busy" ? "busy" : "internal", message: reply.code === "busy" ? scriptTexts.failure.busy() : scriptTexts.failure.internal() });
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true };
}
