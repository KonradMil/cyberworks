/**
 * The JSON boundary of the sandbox. Nothing but JSON text crosses it, in both directions:
 *
 * - into the sandbox: `encodeInput` walks the host value (plain objects, arrays, strings, finite numbers, booleans,
 *   null – nothing else), enforces depth and size, and produces a string that the sandbox parses with its own
 *   `JSON.parse`. No host object, function or prototype is ever handed to the script.
 * - out of the sandbox: the sandbox serializes the result with its own (pre-captured) `JSON.stringify` – getters,
 *   proxies and `toJSON` run THERE, under the sandbox's limits – and the host receives a string; `decodeOutput`
 *   checks size and nesting BEFORE parsing (a 64 KiB string of `[` cannot blow the host stack) and refuses
 *   `__proto__` keys, so a returned object can never become a prototype-pollution gadget in later host code
 *   (`Object.assign`, deep merges).
 */
import { utf8Length } from "./limits";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type BoundaryError = { kind: "size" } | { kind: "depth" } | { kind: "invalid"; detail: string };

const FORBIDDEN_KEYS = new Set(["__proto__"]);

/** Host value → JSON text for the sandbox; refuses anything that is not plain JSON data. */
export function encodeInput(value: unknown, caps: { maxBytes: number; maxDepth: number }): { ok: true; json: string } | { ok: false; error: BoundaryError } {
  const seen = new Set<object>();
  let budget = caps.maxBytes;
  const walk = (v: unknown, depth: number, path: string): string => {
    if (v === null || v === undefined) return "null";
    switch (typeof v) {
      case "string":
        return JSON.stringify(v);
      case "boolean":
        return v ? "true" : "false";
      case "number":
        if (!Number.isFinite(v)) throw { kind: "invalid", detail: `${path || "wartość"}: liczba musi być skończona` } satisfies BoundaryError;
        return JSON.stringify(v);
      case "object": {
        if (depth >= caps.maxDepth) throw { kind: "depth" } satisfies BoundaryError;
        if (seen.has(v)) throw { kind: "invalid", detail: `${path || "wartość"}: cykliczne odwołanie` } satisfies BoundaryError;
        const proto = Object.getPrototypeOf(v);
        const isArr = Array.isArray(v);
        if (!isArr && proto !== Object.prototype && proto !== null) {
          throw { kind: "invalid", detail: `${path || "wartość"}: dozwolone są tylko zwykłe obiekty, tablice i wartości proste` } satisfies BoundaryError;
        }
        seen.add(v);
        let out: string;
        if (isArr) {
          const parts: string[] = [];
          for (let i = 0; i < v.length; i++) {
            parts.push(walk(v[i], depth + 1, `${path}[${i}]`));
            charge(parts[i]!.length + 1);
          }
          out = `[${parts.join(",")}]`;
        } else {
          const parts: string[] = [];
          for (const key of Object.keys(v)) {
            if (FORBIDDEN_KEYS.has(key)) throw { kind: "invalid", detail: `${path || "wartość"}: klucz __proto__ jest niedozwolony` } satisfies BoundaryError;
            const desc = Object.getOwnPropertyDescriptor(v, key)!;
            if (!("value" in desc)) throw { kind: "invalid", detail: `${path}.${key}: akcesory (get/set) są niedozwolone` } satisfies BoundaryError;
            if (desc.value === undefined || typeof desc.value === "function" || typeof desc.value === "symbol") continue;
            const item = `${JSON.stringify(key)}:${walk(desc.value, depth + 1, `${path}.${key}`)}`;
            charge(item.length + 1);
            parts.push(item);
          }
          out = `{${parts.join(",")}}`;
        }
        seen.delete(v);
        return out;
      }
      default:
        throw { kind: "invalid", detail: `${path || "wartość"}: typ ${typeof v} nie jest wartością JSON` } satisfies BoundaryError;
    }
  };
  const charge = (n: number) => {
    budget -= n;
    if (budget < 0) throw { kind: "size" } satisfies BoundaryError;
  };
  try {
    const json = walk(value, 0, "");
    if (utf8Length(json) > caps.maxBytes) return { ok: false, error: { kind: "size" } };
    return { ok: true, json };
  } catch (e) {
    if (e && typeof e === "object" && "kind" in e) return { ok: false, error: e as BoundaryError };
    throw e;
  }
}

/** Maximum nesting of JSON text, scanned without parsing (strings skipped). */
export function jsonDepth(text: string): number {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92 /* \ */) i++;
      else if (c === 34 /* " */) inString = false;
      continue;
    }
    if (c === 34) inString = true;
    else if (c === 91 /* [ */ || c === 123 /* { */) {
      depth++;
      if (depth > max) max = depth;
    } else if (c === 93 || c === 125) depth--;
  }
  return max;
}

/** JSON text from the sandbox → host value, with size / depth checked before parsing and `__proto__` refused. */
export function decodeOutput(text: string, caps: { maxBytes: number; maxDepth: number }): { ok: true; value: JsonValue } | { ok: false; error: BoundaryError } {
  if (text.length > caps.maxBytes || utf8Length(text) > caps.maxBytes) return { ok: false, error: { kind: "size" } };
  if (jsonDepth(text) > caps.maxDepth) return { ok: false, error: { kind: "depth" } };
  let bad: string | null = null;
  let value: JsonValue;
  try {
    value = JSON.parse(text, function (key, v: unknown) {
      if (FORBIDDEN_KEYS.has(key)) bad = key;
      return v;
    }) as JsonValue;
  } catch (e) {
    return { ok: false, error: { kind: "invalid", detail: e instanceof Error ? e.message : "niepoprawny JSON" } };
  }
  if (bad) return { ok: false, error: { kind: "invalid", detail: `klucz ${bad} jest niedozwolony` } };
  return { ok: true, value };
}
