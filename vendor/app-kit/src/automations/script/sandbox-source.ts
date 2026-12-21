/**
 * The two pieces of plain JavaScript the script step runs outside the TypeScript toolchain:
 *
 * - `BOOTSTRAP_SOURCE` is evaluated INSIDE the QuickJS sandbox before the script. It captures the intrinsics it needs
 *   (`JSON.parse`, `JSON.stringify`, `Reflect.apply`, …) into a closure before user code can touch them, and builds
 *   the frozen `ctx` object. It receives exactly two host functions (log, date) as arguments – nothing is put on the
 *   sandbox's global object.
 * - `WORKER_SOURCE` is the body of the worker thread (`new Worker(src, { eval: true })` – a string, so it survives
 *   any bundler and needs no separate file). It loads QuickJS (WASM), runs one job at a time in a FRESH QuickJS
 *   runtime + context, and reports a plain result. The worker itself is not the security boundary (it is a normal
 *   Node thread); it gives the host a hard wall-clock kill (`worker.terminate()`) and keeps CPU-bound scripts off
 *   the host's event loop.
 *
 * Both are kept free of template-literal syntax so they can live in TS string constants verbatim.
 */

export const BOOTSTRAP_SOURCE = String.raw`(function (hostLog, hostDate, metaJson) {
  "use strict";
  var parse = JSON.parse, stringify = JSON.stringify, apply = Reflect.apply, freeze = Object.freeze;
  var StringCtor = String, ErrorCtor = Error, TypeErrorCtor = TypeError;
  var strSlice = String.prototype.slice;
  var meta = parse(metaJson);
  var lineCap = meta.lineCap;
  function cut(s, n) { return s.length > n ? apply(strSlice, s, [0, n]) + "…" : s; }
  function show(v) {
    if (typeof v === "string") return v;
    try { var s = stringify(v); if (typeof s === "string") return s; } catch (e) {}
    try { return StringCtor(v); } catch (e) { return "[wartość]"; }
  }
  function log() {
    var line = "";
    for (var i = 0; i < arguments.length; i++) {
      line += (i ? " " : "") + show(arguments[i]);
      if (line.length > lineCap) break;
    }
    hostLog(cut(line, lineCap));
  }
  function callDate(op, args) {
    var r = parse(hostDate(op, stringify(args)));
    if (typeof r.e === "string") throw new ErrorCtor(r.e);
    return r.v;
  }
  var date = freeze({
    parts: function (iso) { return callDate("parts", [iso]); },
    format: function (value, kind) { return callDate("format", [value, kind === undefined ? "datetime" : kind]); },
    toUtc: function (day, time) { return callDate("toUtc", [day, time === undefined ? "00:00" : time]); },
    addDays: function (day, n) { return callDate("addDays", [day, n]); },
    today: function () { return callDate("today", []); }
  });
  var ctx = freeze({ timezone: meta.timezone, now: meta.now, log: freeze(log), date: date });
  function finish(v) {
    if (typeof v === "function" || typeof v === "symbol") throw new TypeErrorCtor("zwrócono " + typeof v + " zamiast wartości JSON");
    if (v === undefined) return "null";
    var s = stringify(v);
    if (typeof s !== "string") throw new TypeErrorCtor("wynik nie daje się zapisać jako JSON");
    return s;
  }
  function describe(e) {
    var name = "Error", message = "";
    try {
      if (e !== null && typeof e === "object") {
        var n = e.name, m = e.message;
        if (typeof n === "string") name = n;
        message = typeof m === "string" ? m : show(e);
      } else { name = "throw"; message = show(e); }
    } catch (x) { message = "[nieczytelny błąd]"; }
    return stringify({ name: cut(StringCtor(name), 100), message: cut(StringCtor(message), 1000) });
  }
  function input(json) { return parse(json); }
  return freeze({ ctx: ctx, input: input, finish: finish, describe: describe });
})`;

export const WORKER_SOURCE = String.raw`"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const path = require("node:path");

function load(name) {
  let last;
  for (const base of workerData.bases) {
    try {
      return createRequire(path.join(base, "__app_kit_script__.js"))(name);
    } catch (e) { last = e; }
  }
  throw last || new Error("cannot resolve " + name);
}

const BOOT = workerData.bootstrap;
let QJ = null;

// ---- dates in the company's time zone (host side: QuickJS has no Intl) ----
const DTF = new Map();
function dtf(tz) {
  let f = DTF.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    DTF.set(tz, f);
  }
  return f;
}
const WD = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const pad = (n, w) => String(n).padStart(w || 2, "0");
function partsAt(ms, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  const r = { year: +o.year, month: +o.month, day: +o.day, hour: +o.hour, minute: +o.minute, second: +o.second, weekday: WD[o.weekday] };
  r.date = pad(r.year, 4) + "-" + pad(r.month) + "-" + pad(r.day);
  r.time = pad(r.hour) + ":" + pad(r.minute);
  return r;
}
function offsetMin(ms, tz) {
  const p = partsAt(ms, tz);
  const s = Math.floor(ms / 1000) * 1000;
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - s) / 60000);
}
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
function instant(v) {
  if (typeof v !== "string" || v.length > 40 || !ISO_RE.test(v)) throw new Error("oczekiwano chwili w formacie ISO 8601, np. 2026-12-07T08:00:00Z");
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) throw new Error("niepoprawna data: " + v);
  return ms;
}
function day(v) {
  const m = typeof v === "string" ? DAY_RE.exec(v) : null;
  if (!m) throw new Error("oczekiwano daty w formacie RRRR-MM-DD");
  const y = +m[1], mo = +m[2], d = +m[3];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Error("niepoprawna data: " + v);
  return { y: y, mo: mo, d: d, ms: ms };
}
function isoOf(ms) { return new Date(ms).toISOString().replace(".000Z", "Z"); }
function toUtc(dayStr, timeStr, tz) {
  const dd = day(dayStr);
  const t = typeof timeStr === "string" ? TIME_RE.exec(timeStr) : null;
  if (!t || +t[1] > 23 || +t[2] > 59 || (t[3] && +t[3] > 59)) throw new Error("oczekiwano godziny w formacie GG:MM");
  const local = Date.UTC(dd.y, dd.mo - 1, dd.d, +t[1], +t[2], t[3] ? +t[3] : 0);
  const want = pad(dd.y, 4) + "-" + pad(dd.mo) + "-" + pad(dd.d) + " " + pad(+t[1]) + ":" + pad(+t[2]);
  const before = offsetMin(local - 36e5 * 14, tz), after = offsetMin(local + 36e5 * 14, tz);
  const candidates = [before, after].map((o) => local - o * 60000).filter((u) => { const p = partsAt(u, tz); return p.date + " " + p.time === want; });
  // Ambiguous (autumn): the earlier instant; nonexistent (spring gap): shifted forward by the gap.
  const utc = candidates.length ? Math.min.apply(null, candidates) : local - before * 60000;
  return isoOf(utc);
}
function dateOp(op, args, job) {
  const tz = job.timezone;
  switch (op) {
    case "parts": return partsAt(instant(args[0]), tz);
    case "format": {
      const kind = args[1];
      if (kind !== "date" && kind !== "time" && kind !== "datetime") throw new Error("format: rodzaj to date, time albo datetime");
      if (kind === "date" && typeof args[0] === "string" && DAY_RE.test(args[0])) { const dd = day(args[0]); return pad(dd.d) + "." + pad(dd.mo) + "." + pad(dd.y, 4); }
      const p = partsAt(instant(args[0]), tz);
      const d = pad(p.day) + "." + pad(p.month) + "." + pad(p.year, 4);
      return kind === "date" ? d : kind === "time" ? p.time : d + " " + p.time;
    }
    case "toUtc": return toUtc(args[0], args[1], tz);
    case "addDays": {
      const dd = day(args[0]);
      const n = args[1];
      if (typeof n !== "number" || !Number.isInteger(n) || Math.abs(n) > 100000) throw new Error("addDays: liczba dni musi być liczbą całkowitą");
      const b = new Date(dd.ms + n * 864e5);
      return pad(b.getUTCFullYear(), 4) + "-" + pad(b.getUTCMonth() + 1) + "-" + pad(b.getUTCDate());
    }
    case "today": return partsAt(Date.parse(job.now), tz).date;
    default: throw new Error("nieznana funkcja daty: " + op);
  }
}

// ---- one run ----
function run(job) {
  const L = job.limits;
  const logs = [];
  let logChars = 0, logDropped = 0;
  let deadline = Date.now() + L.timeMs;
  let interrupted = false;
  let dirty = false;
  const rt = QJ.newRuntime();
  rt.setMemoryLimit(L.memoryBytes);
  rt.setMaxStackSize(L.stackBytes);
  // job.interrupt === false: TESTS ONLY – simulates a sandbox that never yields, to exercise the host's hard kill.
  if (job.interrupt !== false) {
    rt.setInterruptHandler(() => {
      if (Date.now() > deadline) { interrupted = true; return true; }
      return false;
    });
  }
  const vm = rt.newContext();
  const owned = [];
  const own = (h) => { if (h && typeof h.dispose === "function") owned.push(h); return h; };
  let api = null;
  const fail = (code, detail) => ({ ok: false, code: code, detail: detail === undefined ? null : String(detail) });

  // Post-processing (describing an error) gets its own small budget and memory headroom: it is our code.
  function grace() { deadline = Date.now() + 50; interrupted = false; rt.setMemoryLimit(L.memoryBytes + 2 * 1024 * 1024); }

  function describe(errH) {
    let d = { name: "Error", message: "" };
    if (!api) return d;
    try {
      const fn = own(vm.getProp(api, "describe"));
      const r = vm.callFunction(fn, vm.undefined, errH);
      if (r.error) { own(r.error); return d; }
      own(r.value);
      if (vm.typeof(r.value) === "string") d = JSON.parse(vm.getString(r.value));
    } catch (e) {}
    return d;
  }
  function classify(errH, phase) {
    if (interrupted) return fail("time_limit");
    grace();
    const d = describe(errH);
    if (interrupted) return fail("time_limit");
    const text = d.name + ": " + d.message;
    if (d.name === "InternalError" && /out of memory|string too long/.test(d.message)) return fail("memory_limit");
    if (/RangeError/.test(d.name) && /invalid array length|invalid string length/.test(d.message)) return fail("memory_limit");
    if (d.name === "InternalError" && /stack overflow/.test(d.message)) return fail("stack_limit");
    // QuickJS throws a bare null when it cannot even allocate the "out of memory" error (e.g. an endless promise
    // chain filling the heap). A script that deliberately throws null is reported the same way – documented.
    if (d.name === "throw" && d.message === "null") return fail("memory_limit");
    if (phase === "compile" && d.name === "SyntaxError") return fail("syntax_error", d.message);
    if (phase === "output") return fail("output_invalid", d.message);
    return fail("script_error", text);
  }
  // Drives the job queue until the promise settles; a promise that stays pending with no jobs left can never settle.
  function settle(h) {
    for (;;) {
      if (interrupted || Date.now() > deadline) { interrupted = true; return { error: null }; }
      const st = vm.getPromiseState(h);
      if (st.type === "fulfilled") { if (st.value !== h) own(st.value); return { value: st.value }; }
      if (st.type === "rejected") { own(st.error); return { error: st.error }; }
      const r = rt.executePendingJobs(64);
      if (r.error) { own(r.error); return { error: r.error }; }
      if (r.value === 0) return { pending: true };
    }
  }

  function execute() {
    const tz = job.timezone;
    const logFn = own(vm.newFunction("log", (h) => {
      if (vm.typeof(h) !== "string") return;
      const lenH = vm.getProp(h, "length");
      const len = vm.getNumber(lenH);
      lenH.dispose();
      // The bootstrap already cuts a line to logBytes (+ "…"); anything longer did not come from it: dropped uncopied.
      if (logs.length >= L.logLines || logChars >= L.logBytes || len > L.logBytes + 1) { logDropped++; return; }
      let s = vm.getString(h);
      if (logChars + s.length > L.logBytes) s = s.slice(0, Math.max(0, L.logBytes - logChars)) + "…";
      logChars += s.length;
      logs.push(s);
    }));
    const dateFn = own(vm.newFunction("date", (opH, argsH) => {
      let out;
      try {
        if (vm.typeof(opH) !== "string" || vm.typeof(argsH) !== "string") throw new Error("niepoprawne wywołanie");
        const lenH = vm.getProp(argsH, "length");
        const len = vm.getNumber(lenH);
        lenH.dispose();
        if (len > 1024) throw new Error("zbyt długie argumenty");
        const args = JSON.parse(vm.getString(argsH));
        if (!Array.isArray(args)) throw new Error("niepoprawne wywołanie");
        out = JSON.stringify({ v: dateOp(vm.getString(opH), args, job) });
      } catch (e) {
        out = JSON.stringify({ e: "ctx.date: " + String(e && e.message || e) });
      }
      return vm.newString(out);
    }));

    const boot = vm.evalCode(BOOT, "bootstrap.js", { type: "global", strict: true });
    if (boot.error) { own(boot.error); throw new Error("bootstrap failed"); }
    own(boot.value);
    const metaH = own(vm.newString(JSON.stringify({ timezone: tz, now: job.now, lineCap: L.logBytes })));
    const apiR = vm.callFunction(boot.value, vm.undefined, logFn, dateFn, metaH);
    if (apiR.error) { own(apiR.error); throw new Error("bootstrap failed"); }
    api = own(apiR.value);

    // input: JSON text parsed by the sandbox's own JSON.parse
    const inputFn = own(vm.getProp(api, "input"));
    const inputR = vm.callFunction(inputFn, vm.undefined, own(vm.newString(job.inputJson)));
    if (inputR.error) { own(inputR.error); return interrupted ? fail("time_limit") : fail("input_invalid"); }
    const inputH = own(inputR.value);
    const ctxH = own(vm.getProp(api, "ctx"));

    // the script
    const mod = vm.evalCode(job.source, "skrypt.js", { type: "module", strict: true });
    if (mod.error) { own(mod.error); return classify(mod.error, "compile"); }
    own(mod.value);
    const ns = settle(mod.value);
    if (ns.pending) return fail("no_result");
    if (ns.error !== undefined) return ns.error === null ? fail("time_limit") : classify(ns.error, "run");
    const defH = own(vm.getProp(ns.value, "default"));
    if (vm.typeof(defH) !== "function") return fail("no_default");
    const call = vm.callFunction(defH, vm.undefined, inputH, ctxH);
    if (call.error) { own(call.error); return classify(call.error, "run"); }
    own(call.value);
    const res = settle(call.value);
    if (res.pending) return fail("no_result");
    if (res.error !== undefined) return res.error === null ? fail("time_limit") : classify(res.error, "run");

    // output: serialized INSIDE the sandbox (getters, proxies, toJSON run there, under the limits)
    const finishFn = own(vm.getProp(api, "finish"));
    const fin = vm.callFunction(finishFn, vm.undefined, res.value);
    if (fin.error) { own(fin.error); return classify(fin.error, "output"); }
    own(fin.value);
    if (vm.typeof(fin.value) !== "string") return fail("output_invalid", "wynik nie jest tekstem JSON");
    const lenH = own(vm.getProp(fin.value, "length"));
    const len = vm.getNumber(lenH);
    if (len > L.outputBytes) return fail("output_limit", "size");
    return { ok: true, outputJson: vm.getString(fin.value) };
  }

  let reply;
  try {
    reply = execute();
  } catch (e) {
    reply = fail("internal", e && e.message || e);
    dirty = true;
  }
  try {
    for (let i = owned.length - 1; i >= 0; i--) if (owned[i].alive) owned[i].dispose();
    vm.dispose();
    rt.dispose();
  } catch (e) {
    dirty = true;
  }
  if (reply.code === "memory_limit") dirty = true; // WASM memory never shrinks: recycle the worker
  if (logDropped > 0) reply.logDropped = logDropped;
  reply.logs = logs;
  return { reply: reply, dirty: dirty };
}

// Syntax check only: compile the module without running it.
function check(job) {
  const rt = QJ.newRuntime();
  rt.setMemoryLimit(job.limits.memoryBytes);
  rt.setMaxStackSize(job.limits.stackBytes);
  const deadline = Date.now() + job.limits.timeMs;
  rt.setInterruptHandler(() => Date.now() > deadline);
  const vm = rt.newContext();
  let reply, dirty = false;
  try {
    const r = vm.evalCode(job.source, "skrypt.js", { type: "module", strict: true, compileOnly: true });
    if (r.error) {
      const d = vm.dump(r.error);
      r.error.dispose();
      const name = d && typeof d.name === "string" ? d.name : "Error";
      const message = d && typeof d.message === "string" ? d.message.slice(0, 1000) : "";
      reply = name === "SyntaxError" ? { ok: false, code: "syntax_error", detail: message, logs: [] } : { ok: false, code: "internal", detail: name + ": " + message, logs: [] };
    } else {
      r.value.dispose();
      reply = { ok: true, outputJson: "null", logs: [] };
    }
  } catch (e) {
    reply = { ok: false, code: "internal", detail: String(e && e.message || e), logs: [] };
    dirty = true;
  }
  try { vm.dispose(); rt.dispose(); } catch (e) { dirty = true; }
  return { reply: reply, dirty: dirty };
}

parentPort.on("message", (job) => {
  let out;
  try {
    out = job.kind === "check" ? check(job) : run(job);
  } catch (e) {
    out = { reply: { ok: false, code: "internal", detail: String(e && e.message || e), logs: [] }, dirty: true };
  }
  parentPort.postMessage({ type: "result", id: job.id, reply: out.reply, dirty: out.dirty });
});

(async () => {
  const core = load("quickjs-emscripten-core");
  const variant = load("@jitl/quickjs-wasmfile-release-sync");
  QJ = await core.newQuickJSWASMModuleFromVariant(variant.default || variant);
  parentPort.postMessage({ type: "ready" });
})().catch((e) => {
  parentPort.postMessage({ type: "fatal", message: String(e && e.message || e) });
});
`;
