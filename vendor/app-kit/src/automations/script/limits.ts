/**
 * Limits of one script run (docs/script-step.md). Every value has a default and a hard maximum; `resolveLimits`
 * clamps whatever the app configures into [min, max], so a configuration mistake can only make a limit stricter or
 * fall back to the default – never lift it above the maximum.
 */

export interface ScriptLimits {
  /** Wall-clock time of the run (interrupt handler inside the sandbox + a hard worker kill shortly after). */
  timeMs: number;
  /** QuickJS heap (its allocator refuses allocations above it). */
  memoryBytes: number;
  /** QuickJS stack (recursion depth). */
  stackBytes: number;
  /** Serialized output (UTF-8 bytes of its JSON). */
  outputBytes: number;
  /** Serialized input (UTF-8 bytes of its JSON). */
  inputBytes: number;
  /** Nesting depth of input and output (objects + arrays). */
  depth: number;
  /** Captured `ctx.log` text in total (UTF-16 code units; one line is cut at the same value). */
  logBytes: number;
  /** Number of captured `ctx.log` lines. */
  logLines: number;
  /** Source text (UTF-8 bytes). */
  sourceBytes: number;
}

const KiB = 1024;
const MiB = 1024 * 1024;

export const SCRIPT_LIMIT_DEFAULTS: Readonly<ScriptLimits> = Object.freeze({
  timeMs: 1000,
  memoryBytes: 16 * MiB,
  stackBytes: 256 * KiB,
  outputBytes: 64 * KiB,
  inputBytes: 256 * KiB,
  depth: 64,
  logBytes: 8 * KiB,
  logLines: 100,
  sourceBytes: 32 * KiB,
});

export const SCRIPT_LIMIT_MAX: Readonly<ScriptLimits> = Object.freeze({
  timeMs: 5000,
  memoryBytes: 64 * MiB,
  stackBytes: 1 * MiB,
  outputBytes: 64 * KiB,
  inputBytes: 1 * MiB,
  depth: 128,
  logBytes: 64 * KiB,
  logLines: 1000,
  sourceBytes: 32 * KiB,
});

export const SCRIPT_LIMIT_MIN: Readonly<ScriptLimits> = Object.freeze({
  timeMs: 10,
  memoryBytes: 1 * MiB,
  stackBytes: 32 * KiB,
  outputBytes: 16,
  inputBytes: 16,
  depth: 2,
  logBytes: 0,
  logLines: 0,
  sourceBytes: 16,
});

/** Defaults overridden by `partial` (non-finite or non-numeric values ignored), each clamped into [min, max]. */
export function resolveLimits(...layers: Array<Partial<ScriptLimits> | undefined>): ScriptLimits {
  const out = { ...SCRIPT_LIMIT_DEFAULTS };
  for (const layer of layers) {
    if (!layer) continue;
    for (const key of Object.keys(SCRIPT_LIMIT_DEFAULTS) as Array<keyof ScriptLimits>) {
      const v = layer[key];
      if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.floor(v);
    }
  }
  for (const key of Object.keys(out) as Array<keyof ScriptLimits>) {
    out[key] = Math.min(SCRIPT_LIMIT_MAX[key], Math.max(SCRIPT_LIMIT_MIN[key], out[key]));
  }
  return out;
}

/** UTF-8 length without Buffer (isomorphic). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}
