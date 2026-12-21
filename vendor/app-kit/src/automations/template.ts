/**
 * Placeholders in step inputs – a tiny substitution language, never code:
 *
 *   {{object.customer.firstName}}                    a value by path
 *   {{object.start | datetime}}                      … through a formatter
 *   {{object.note | default:"brak notatki"}}         formatter with one argument (quoted, or a bare word)
 *
 * Paths: `event.<field>` (the triggering event's fields), `object.<…>` (the trigger's object as the platform API
 * returns it at company level), `steps.<step id>.<…>` (the object an earlier step returned), `schedule.<…>` (the
 * planned firing of a schedule trigger: `plannedAt`, `date`, `time`, `weekday`) and `button.<…>` (the press of a
 * button trigger: `pressedAt`, `pressedBy.name`, `pressedBy.id`). Segments are names,
 * array indexes (`object.items.0.name`) or record keys of `[A-Za-z0-9_-]` – ids used as keys (FormWorks answers by
 * question id: `object.answers.q-1x_Ab.value`) may contain `-`. There is no escaping: `{{` always opens a placeholder.
 *
 * Rendering:
 * - a string that is exactly one placeholder without formatters keeps the value's JSON type (number, boolean, object,
 *   array; a missing value becomes `null`) – so a step can pass ids and numbers on unchanged;
 * - anything else renders to a string; a missing (absent or null) value renders as "" and is reported in `missing`.
 *
 * Formatters (dates in the company's time zone, through Intl – DST-aware):
 *   date      "2026-12-07T08:00:00Z" → "07.12.2026"; a calendar date "2026-12-07" → "07.12.2026"
 *   time      → "09:00"            datetime → "07.12.2026 09:00"
 *   money     integer grosze → "80,00 zł"
 *   upper, lower, trim
 *   default:"x"   used when the value is missing or ""
 */

export const FORMATTERS = ["date", "time", "datetime", "money", "upper", "lower", "trim", "default"] as const;
export type FormatterName = (typeof FORMATTERS)[number];
const NEEDS_ARG: ReadonlySet<string> = new Set(["default"]);

export const ROOTS = ["event", "object", "steps", "schedule", "button"] as const;
export const PATH_RE = /^(event|object|steps|schedule|button)(\.[A-Za-z0-9_-]+)+$/;

export interface Formatter {
  name: string;
  arg?: string;
}

export interface Placeholder {
  /** The whole `{{…}}` text. */
  raw: string;
  path: string;
  formatters: Formatter[];
}

export type Segment = { text: string } | { placeholder: Placeholder };

export interface TemplateError {
  code: "unclosed" | "bad_path" | "unknown_formatter" | "formatter_arg";
  /** The offending placeholder text or formatter name. */
  near: string;
}

const PLACEHOLDER_RE = /\{\{([\s\S]*?)\}\}/g;

export function isDynamic(s: string): boolean {
  return s.includes("{{");
}

/** `"{{path}}"` exactly – the rendered value keeps its JSON type. */
export function isWholePlaceholder(s: string): boolean {
  const parsed = parseTemplate(s);
  return parsed.errors.length === 0 && parsed.segments.length === 1 && "placeholder" in parsed.segments[0]! && parsed.segments[0].placeholder.formatters.length === 0;
}

function parseFormatter(raw: string): Formatter | TemplateError {
  const m = /^([a-z]+)(?:\s*:\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_.,-]+)))?$/.exec(raw.trim());
  if (!m) return { code: "unknown_formatter", near: raw.trim() };
  const name = m[1]!;
  if (!(FORMATTERS as readonly string[]).includes(name)) return { code: "unknown_formatter", near: name };
  const arg = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3];
  if (NEEDS_ARG.has(name) !== (arg !== undefined)) return { code: "formatter_arg", near: name };
  return arg === undefined ? { name } : { name, arg };
}

export function parseTemplate(s: string): { segments: Segment[]; errors: TemplateError[] } {
  const segments: Segment[] = [];
  const errors: TemplateError[] = [];
  let last = 0;
  for (const m of s.matchAll(PLACEHOLDER_RE)) {
    if (m.index > last) segments.push({ text: s.slice(last, m.index) });
    last = m.index + m[0].length;
    const [pathPart, ...fmtParts] = splitPipes(m[1]!);
    const path = (pathPart ?? "").trim();
    if (!PATH_RE.test(path)) {
      errors.push({ code: "bad_path", near: m[0] });
      segments.push({ text: m[0] }); // stays literal text
      continue;
    }
    const formatters: Formatter[] = [];
    for (const f of fmtParts) {
      const parsed = parseFormatter(f);
      if ("code" in parsed) errors.push(parsed);
      else formatters.push(parsed);
    }
    segments.push({ placeholder: { raw: m[0], path, formatters } });
  }
  const rest = s.slice(last);
  if (rest.includes("{{")) errors.push({ code: "unclosed", near: rest.slice(rest.indexOf("{{"), rest.indexOf("{{") + 30) });
  if (rest) segments.push({ text: rest });
  return { segments, errors };
}

/** Splits on `|` outside double quotes. */
function splitPipes(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && quoted && i + 1 < s.length) {
      cur += c + s[++i];
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (c === "|" && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** Every placeholder of every string inside `value` (objects and arrays are walked), with its JSON Pointer. */
export function collectPlaceholders(value: unknown, path = ""): Array<{ pointer: string; placeholder?: Placeholder; error?: TemplateError }> {
  const out: Array<{ pointer: string; placeholder?: Placeholder; error?: TemplateError }> = [];
  if (typeof value === "string") {
    if (!isDynamic(value)) return out;
    const parsed = parseTemplate(value);
    for (const e of parsed.errors) out.push({ pointer: path, error: e });
    for (const seg of parsed.segments) if ("placeholder" in seg) out.push({ pointer: path, placeholder: seg.placeholder });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...collectPlaceholders(v, `${path}/${i}`)));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) out.push(...collectPlaceholders(v, `${path}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`));
  }
  return out;
}

// --- values ------------------------------------------------------------------------------------------------------

/** Value at a dotted path in the render scope; undefined when any segment is missing. */
export function lookup(scope: Record<string, unknown>, path: string): unknown {
  let cur: unknown = scope;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return undefined;
      cur = cur[Number(seg)];
    } else if (typeof cur === "object") {
      cur = Object.hasOwn(cur, seg) ? (cur as Record<string, unknown>)[seg] : undefined;
    } else return undefined;
  }
  return cur;
}

const isMissing = (v: unknown) => v === undefined || v === null;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function zonedParts(iso: string, timeZone: string): Record<string, string> | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

function formatDate(v: unknown, kind: "date" | "time" | "datetime", timeZone: string): string {
  const s = String(v);
  const dateOnly = DATE_ONLY_RE.exec(s);
  if (dateOnly) return kind === "time" ? "" : `${dateOnly[3]}.${dateOnly[2]}.${dateOnly[1]}`;
  const p = zonedParts(s, timeZone);
  if (!p) return s;
  const date = `${p.day}.${p.month}.${p.year}`;
  const time = `${p.hour}:${p.minute}`;
  return kind === "date" ? date : kind === "time" ? time : `${date} ${time}`;
}

function formatMoney(v: unknown): string {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n)) return String(v);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const zl = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${zl},${String(abs % 100).padStart(2, "0")} zł`;
}

function applyFormatter(v: unknown, f: Formatter, timeZone: string): unknown {
  switch (f.name) {
    case "default":
      return isMissing(v) || v === "" ? f.arg : v;
    case "date":
    case "time":
    case "datetime":
      return isMissing(v) ? v : formatDate(v, f.name, timeZone);
    case "money":
      return isMissing(v) ? v : formatMoney(v);
    case "upper":
      return isMissing(v) ? v : toText(v).toLocaleUpperCase("pl");
    case "lower":
      return isMissing(v) ? v : toText(v).toLocaleLowerCase("pl");
    case "trim":
      return isMissing(v) ? v : toText(v).trim();
    default:
      return v;
  }
}

function toText(v: unknown): string {
  if (isMissing(v)) return "";
  if (Array.isArray(v)) return v.map(toText).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export interface RenderOptions {
  timeZone: string;
}

export interface RenderResult {
  value: unknown;
  /** Paths that were absent or null (rendered as "" / null). */
  missing: string[];
}

function renderString(s: string, scope: Record<string, unknown>, opts: RenderOptions, missing: Set<string>): unknown {
  if (!isDynamic(s)) return s;
  const { segments } = parseTemplate(s);
  const evalPh = (ph: Placeholder) => {
    let v = lookup(scope, ph.path);
    for (const f of ph.formatters) v = applyFormatter(v, f, opts.timeZone);
    if (isMissing(v)) missing.add(ph.path);
    return v;
  };
  if (segments.length === 1 && "placeholder" in segments[0]! && segments[0].placeholder.formatters.length === 0) {
    const v = evalPh(segments[0].placeholder);
    return v === undefined ? null : v;
  }
  // Malformed placeholders were rejected when the rule was saved; at run time they stay as literal text.
  return segments.map((seg) => ("text" in seg ? seg.text : toText(evalPh(seg.placeholder)))).join("");
}

/** Renders every string inside `value` (objects and arrays are walked; keys are never templated). */
export function render(value: unknown, scope: Record<string, unknown>, opts: RenderOptions): RenderResult {
  const missing = new Set<string>();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return renderString(v, scope, opts, missing);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(value);
  return { value: out, missing: [...missing] };
}
