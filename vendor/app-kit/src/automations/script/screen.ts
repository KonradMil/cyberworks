/**
 * Save-time checks that need no sandbox: size, `{{` (template injection), and a static screen for constructs that
 * cannot work in the sandbox – so the author gets a helpful Polish message instead of a ReferenceError at 3 a.m.
 *
 * The screen is a convenience, NOT a security boundary: it is a regex over the text and is trivially bypassed
 * (`globalThis["fe" + "tch"]`). The boundary is the sandbox (QuickJS-WASM, see sandbox.ts): whatever slips through the
 * screen still finds no network, no modules, no process there.
 */
import { resolveLimits, utf8Length, type ScriptLimits } from "./limits";
import { scriptTexts, type ScriptErrorCode } from "./texts";

export interface ScriptIssue {
  code: ScriptErrorCode;
  /** Polish, for the person. */
  message: string;
  /** 1-based line of the offending construct, when known. */
  line?: number;
}

const SCREEN: ReadonlyArray<{ re: RegExp; text: keyof typeof scriptTexts.screen }> = [
  { re: /(^|[^.\w$])import\s*\(/, text: "import" },
  { re: /(^|[\n;])\s*import\s+[\w${*'"]/, text: "import" },
  { re: /(^|[^.\w$])require\s*\(/, text: "require" },
  { re: /(^|[^.\w$])process\s*(\.|\[)/, text: "process" },
  { re: /(^|[^.\w$])(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(|new\s+(XMLHttpRequest|WebSocket|EventSource)\b/, text: "network" },
  { re: /(^|[^.\w$])(setTimeout|setInterval|setImmediate|queueMicrotask)\s*\(/, text: "timers" },
  { re: /(^|[^.\w$])eval\s*\(|(^|[^.\w$])(new\s+)?Function\s*\(/, text: "eval" },
  { re: /\.\s*constructor\s*\.\s*constructor\b|\[\s*["'`]constructor["'`]\s*\]\s*\[\s*["'`]constructor["'`]\s*\]/, text: "constructorChain" },
  { re: /(^|[\n;])\s*export\s+(?!default\b)/, text: "exportOther" },
  { re: /\bctx\s*\.\s*(call|invoke|action|actions|fetch|http|request)\b/, text: "callApps" },
];

/** Blanks out comments (keeps line breaks), so commented-out code does not trip the screen. Strings stay. */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i]!;
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < src.length) {
        out += n;
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const lineOf = (s: string, index: number) => s.slice(0, index).split("\n").length;

/** `export default` present → the source is a module; otherwise it is the body of `async (input, ctx) => {…}`. */
export function isModuleSource(source: string): boolean {
  return /(^|[\n;{}])\s*export\s+default\b/.test(stripComments(source));
}

/**
 * The module text evaluated in the sandbox. A body is wrapped as the default export; a `}` in the body that closes the
 * wrapper early only yields more module-level code – which runs in the same sandbox, so it gains nothing.
 */
export function toModuleSource(source: string): string {
  return isModuleSource(source) ? source : `export default async function (input, ctx) {\n${source}\n}\n`;
}

/** Synchronous save-time checks (no sandbox): size, `{{`, static screen. Empty = passed. */
export function screenScript(source: unknown, limits?: Partial<ScriptLimits>): ScriptIssue[] {
  const l = resolveLimits(limits);
  const t = scriptTexts.failure;
  if (typeof source !== "string") return [{ code: "syntax_error", message: t.syntax_error("kod skryptu musi być tekstem") }];
  if (utf8Length(source) > l.sourceBytes) return [{ code: "source_limit", message: t.source_limit(l) }];
  const issues: ScriptIssue[] = [];
  const tpl = source.indexOf("{{");
  if (tpl >= 0) issues.push({ code: "template_in_source", message: t.template_in_source(), line: lineOf(source, tpl) });
  const code = stripComments(source);
  for (const rule of SCREEN) {
    const m = rule.re.exec(code);
    if (m) issues.push({ code: "forbidden", message: t.forbidden(scriptTexts.screen[rule.text]), line: lineOf(code, m.index + (m[1]?.length ?? 0)) });
  }
  return issues;
}
