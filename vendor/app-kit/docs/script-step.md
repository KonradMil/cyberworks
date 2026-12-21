# Script step (`mikroapps.script.run`)

Plan stage 13 ("Skrypty"): a company's own JavaScript as a step of an automation rule – e.g. a price from a price
list that depends on the vehicle. Code: `src/automations/script/` (subpath `@mikroapps/app-kit/automations/script`,
**server only**). Tests: `test/automations-script/`.

The script author is untrusted: a company admin, or an AI assistant acting for one, writes code that runs inside
the vendor's server process, next to other companies' data. Everything below follows from that.

## 1. What a script is

```json
{ "id": "cena", "action": "mikroapps.script.run",
  "input": {
    "acknowledgedScript": true,
    "source": "const cennik = { osobowy: 15000, dostawczy: 22000 };\nconst base = cennik[input.pojazd];\nif (base === undefined) throw new Error('Nieznany pojazd: ' + input.pojazd);\nconst weekend = ctx.date.parts(input.start).weekday >= 6;\nreturn { priceGrosze: weekend ? Math.round(base * 1.2) : base };",
    "input": { "pojazd": "{{object.customFields.pojazd}}", "start": "{{object.start}}" } } }
```

Later steps read `{{steps.cena.priceGrosze}}`.

- `source` is either the **body** of `async (input, ctx) => { … }` or a **module** with
  `export default async function (input, ctx) { … }` (detected by `export default`). No other exports, no imports.
- `input` (optional, default `null`) is any JSON value, rendered by the rule's templates – the ONLY way data gets in.
- The return value (or the value the returned promise resolves to) must be JSON; it becomes the step's output.
  `undefined` → `null`; inside objects, `undefined` / functions are dropped exactly like `JSON.stringify` does.
  Returning a function, symbol, BigInt, a cyclic value, or an object with a `__proto__` key fails the step.
- `acknowledgedScript: true` is required (JSON Schema `const: true`). It lives inside `input` because the step
  object is strict in rule format v1 – no format change was needed.
- **`source` must not contain `{{`.** The engine renders every string of a step input; a placeholder inside code
  would splice company data (a customer's note, a form answer) into the program – code injection by whoever can
  write that data. `scriptStepIssues` refuses it at save time and before each run; `builtinScriptStep.invoke` also
  refuses a rendered source containing `{{` or differing from `declaredSource` (the source as saved).

### The `ctx` object (the whole host API of v1)

| | |
|---|---|
| `ctx.log(...values)` | one run-log line per call: the values joined with a space, each rendered as follows – a **string as it is** (no quotes: `ctx.log("start", input.pojazd)` → `start Opel`); any other value as `JSON.stringify` gives it (`42`, `true`, `null`, `{"a":1}`, `[1,2]`); a value JSON cannot render (`undefined`, a function, a symbol, a cyclic object, a BigInt) as `String(v)` (`undefined`), else `[wartość]`. A line is cut at 8 KiB with `…`; at most 100 lines and 8 KiB in total per run (the rest is dropped and counted) |
| `ctx.timezone` | the company's IANA zone (`Europe/Warsaw`) |
| `ctx.now` | ISO instant of the run start (UTC) |
| `ctx.date.parts(iso)` | `{ year, month, day, hour, minute, second, weekday (1 = Mon … 7 = Sun), date: "RRRR-MM-DD", time: "GG:MM" }` in the company's zone |
| `ctx.date.format(isoOrDay, "date" \| "time" \| "datetime")` | `"07.12.2026"`, `"09:00"`, `"07.12.2026 09:00"` (same as the template formatters) |
| `ctx.date.toUtc("RRRR-MM-DD", "GG:MM")` | local wall time → UTC ISO; DST gap → shifted forward, DST fold → the earlier instant |
| `ctx.date.addDays("RRRR-MM-DD", n)` | calendar arithmetic |
| `ctx.date.today()` | the company's calendar date at `ctx.now` |

`ctx` and `ctx.date` are frozen. Date helpers run on the host side (QuickJS has no `Intl`) and take/return only
strings and numbers through JSON.

**Deliberately not available:** network, files, modules, timers, environment, process, and **calling other apps'
actions**. A rule does that with ordinary steps: before the script (results go in through `input`) and after it
(the script's output goes out through `{{steps.<id>.…}}`). A script only computes.

## 2. Isolation technology

| Option | Verdict |
|---|---|
| Node `vm` module | **Rejected.** Node's own documentation: "The node:vm module is not a security mechanism. Do not use it to run untrusted code." Contexts share the V8 heap and the host's intrinsics are one `constructor.constructor` away (`this.constructor.constructor('return process')()` escapes); no memory limit; `timeout` covers only synchronous code (a promise / microtask loop outlives it); a hung context blocks the host's event loop. |
| vm2 and similar wrappers | **Rejected.** Built on `vm` with proxies in the same isolate; a long history of critical sandbox escapes – the design is the problem. |
| `isolated-vm` (7.0.2) | Real boundary (separate V8 isolate, heap limit) but a **native addon** (`node-gyp` install script; Python + C++ toolchain or a matching prebuilt binary per Node ABI). The apps deploy with a plain `pnpm install` on Railway – a native build step is exactly what we must not depend on. Its README also states it is "in maintenance mode". |
| Worker thread alone | **Not a boundary.** A worker is a full Node environment (`require`, `fs`, `net`, `process`). Useful for what it is: a hard kill (`terminate()`) and keeping CPU off the host's event loop. |
| Separate process / container (gVisor, Firecracker) | Strongest, but needs nested virtualisation or a separate service; not available on a plain Railway container. See §7. |
| **QuickJS compiled to WebAssembly** (`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`) | **Chosen**, inside a worker thread. |

Why QuickJS-WASM in a worker:

- **A real boundary with nothing on the other side.** The script runs in a separate JS engine compiled to WASM. Its
  global object holds only ECMAScript built-ins – no `require`, `process`, `fetch`, timers, `WebAssembly`, `Atomics`,
  no module loader (tested: `test/automations-script/sandbox.test.ts` › "no ambient capabilities"). Escaping
  requires a bug in QuickJS **and** a way out of the WASM linear memory, which WASM's memory safety prevents by
  design. The WASM module's imports (19 functions + its memory) are emscripten runtime shims (clock, abort, stdio)
  and quickjs-emscripten's callback trampolines (interrupt handler, host functions, module loader – which is never
  installed); the script reaches host code only through the two host functions we register.
- **Pure JS + WASM install.** No native build step; `pnpm install` copies files.
- **Deterministic limits**: QuickJS's allocator enforces the memory limit (`setMemoryLimit`), the stack limit
  (`setMaxStackSize`), and calls an interrupt handler regularly – including inside the regex engine – for CPU time.
- **The worker adds** a hard wall-clock kill the sandbox cannot resist and keeps CPU-bound scripts off the host's
  event loop; a pool bounds concurrency.

Dependency, pinned exactly: **`quickjs-emscripten-core@0.32.0`** and **`@jitl/quickjs-wasmfile-release-sync@0.32.0`**
(transitively `@jitl/quickjs-ffi-types@0.32.0`), licence **MIT** (Jake Teton-Landis); the variant vendors
**bellard/quickjs 2025-09-13** (MIT). 0.32.0 was released on 2026-02-16 after a ~17-month gap since 0.31.0 –
maintenance is real but slow, by one maintainer; see §6 for what that means operationally. The release-sync variant
is used (no asyncify: host functions are synchronous, smaller and faster).

## 3. Limits

All limits have a default and a hard maximum (`limits.ts`); `resolveLimits` clamps configuration into range, so a
configuration mistake can only make a limit stricter.

| Limit | Default | Max | Enforcement | Failure (`code` → `userMessage`) |
|---|---|---|---|---|
| Wall-clock time | 1 s | 5 s | QuickJS interrupt handler (checks the deadline during bytecode and regex execution, in every promise job) + the pool's hard `worker.terminate()` at `timeMs + 250 ms` | `time_limit` → "Skrypt przekroczył limit czasu (1000 ms) i został przerwany." |
| Memory | 16 MB | 64 MB | QuickJS `setMemoryLimit` (every allocation); the worker is recycled afterwards (WASM memory never shrinks) | `memory_limit` → "Skrypt przekroczył limit pamięci (16 MB) …" |
| Stack | 256 KiB | 1 MiB | QuickJS `setMaxStackSize` | `stack_limit` → "… limit głębokości wywołań (zbyt głęboka rekurencja) …" |
| Output | 64 KiB | 64 KiB | serialized in the sandbox; length checked before the host copies it; exact UTF-8 size before parsing | `output_limit` → "Wynik skryptu przekracza limit rozmiaru (64 KiB)." |
| Nesting (in / out) | 64 | 128 | input: host walk; output: bracket scan **before** `JSON.parse` | `input_limit` / `output_limit` (depth) |
| Input | 256 KiB | 1 MiB | host encoder (budgeted while walking) | `input_limit` |
| Log | 8 KiB, 100 lines | 64 KiB, 1000 lines | length read in the sandbox, string copied only if within the cap; dropped lines counted | a final line "… (pominięto N wpisów dziennika – przekroczony limit)" |
| Source | 32 KiB | 32 KiB | before anything runs | `source_limit` → "Kod skryptu przekracza limit rozmiaru (32 KiB)." |
| Concurrency | 2 workers, queue 50, queue timeout 5 s | 16 workers | `ScriptPool` | `busy` (retryable) |

Other failures: `syntax_error`, `no_default`, `script_error` ("Skrypt zgłosił błąd: Error: …" – the author's own
message), `no_result` (a returned promise that can never settle: no jobs left – detected immediately, no waiting),
`output_invalid`, `input_invalid`, `timezone_invalid`, `disabled`, `not_acknowledged`, `template_in_source`,
`internal` (retryable). Only `busy` and `internal` are `retryable`: a script that hit a limit would hit it again.

Note: QuickJS throws a bare `null` when it cannot even allocate the "out of memory" error (e.g. an endless
self-chaining promise filling the heap); a thrown `null` is therefore reported as `memory_limit`. A script that
deliberately throws `null` gets the same message.

Measured on the development machine (Apple silicon, Node 22.22): 20 scripts in parallel on 4 workers, 5 of them
`while (true) {}` with a 500 ms limit – the 15 others all succeed, wall time ≈ 1.0 s, host event-loop delay
**max 1.5–3.1 ms** (`monitorEventLoopDelay`, 1 ms resolution; p99 ≈ 1.3 ms), threshold in the test 50 ms.

## 4. The boundary (what crosses, and how)

- **In**: `encodeInput` walks the host value – only plain objects (prototype `Object.prototype` or `null`), arrays,
  strings, finite numbers, booleans, null; no accessors, cycles, `__proto__` keys, class instances, Dates, Maps –
  and produces JSON text; the sandbox parses it with its own `JSON.parse`. No host object or function reference is
  ever handed in.
- **Host functions**: exactly two (log, date), passed as arguments to an in-sandbox bootstrap – never placed on the
  global object. They accept only strings (type-checked, length read before copying) and return strings.
- **Bootstrap**: captures `JSON.parse`, `JSON.stringify`, `Reflect.apply`, … before the script runs; overwriting
  `JSON.stringify` or polluting `Object.prototype` inside the sandbox cannot change what the host receives.
- **Out**: the result is serialized **inside** the sandbox – getters, proxies and `toJSON` run there, under the
  same limits (a getter that loops forever is a `time_limit`). The host receives one string, checks its size and
  depth before parsing, parses it into fresh host objects (normal `Object.prototype`) and refuses `__proto__` keys
  so the output can never act as a prototype-pollution gadget in later host code (`Object.assign`, deep merges).
- **Between runs**: every run gets a fresh QuickJS runtime and context (globals, prototype pollution, pending jobs
  are gone – tested on the same worker). Workers are recycled after 200 jobs, after a memory-limit failure and after
  anything unexpected (e.g. QuickJS refusing to free a runtime after an OOM – WASM abort → the worker is replaced).

## 5. Integration

Exports (`@mikroapps/app-kit/automations/script`):

- `runScript({ source, input, timezone, limits?, now?, pool? })` →
  `{ ok: true, output, logs, durationMs } | { ok: false, code, userMessage, message, retryable, logs, durationMs }`.
  Never throws for anything the script does.
- `validateScript(source, { limits?, pool? })` → `{ ok: true } | { ok: false, issues: [{ code, message, line? }] }`:
  size, `{{`, the static screen, and a syntax check compiled inside the sandbox (never run).
- `screenScript(source)` – the synchronous part (no sandbox).
- `SCRIPT_ACTION` (`"mikroapps.script.run"`), `scriptStepInputSchema(limits?)` (Polish titles),
  `scriptActionInfo(config)`, `builtinScriptActions(config)` (`[]` when disabled), `scriptStepIssues(def, config)`,
  `builtinScriptStep` (`{ name, app, info, actions, invoke(input, { timezone, config, declaredSource?, now?, pool? }) }`
  → the engine's `InvokeResult` plus `logs`).
- Feature flag: `ScriptsConfig = { enabled: boolean | (() => boolean), limits? }`; `scriptsEnabled(config)`;
  `scriptEditingAllowed({ config, role })` (owner only); `scriptStepsChanged(before, after)` – whether a save adds,
  removes or changes script code (a non-owner may still edit the rest of a rule that contains scripts).
- Pool: `scriptPool(options?)` (process-wide, `globalSingleton`), `resetScriptPool(options?)`, `ScriptPool`.

Wiring in an app (Bookworks shown; the runner is `server/automations/`):

1. `environment.ts`: append `...builtinScriptActions(appConfig.scripts)` to the built-in actions.
2. `invoke.ts` / `builtin.ts`: for `action === SCRIPT_ACTION` call
   `builtinScriptStep.invoke(input, { timezone: tenant.timezone, config: appConfig.scripts, declaredSource: <the step's source as saved> })`
   and store `result.logs` in the step record of the run log (the engine's `StepRecord` has no `logs` field yet –
   add `logs?: string[]`).
3. Rule save (editor action, API, import) and before every run: add `scriptStepIssues(def, config)` to the rule
   issues; at save time also `await validateScript(source)` per script step. If `scriptStepsChanged(previous, next)`
   and not `scriptEditingAllowed({ config, role })` → refuse the save.
4. Dependencies: the app (the package that runs `next start`, e.g. `apps/web`) adds
   `"quickjs-emscripten-core": "0.32.0"` and `"@jitl/quickjs-wasmfile-release-sync": "0.32.0"` (exact versions).
   The worker loads them at run time with `require` resolved from the kit's directory and `process.cwd()` (or
   `ScriptPool({ moduleBases })`), so they are never bundled; with `output: "standalone"` add them to
   `outputFileTracingIncludes` (the `.wasm` file must ship).
5. Configuration: `scripts: { enabled: env.SCRIPTS_ENABLED === "1", limits: {} }` – `enabled` as a function makes it
   a kill switch read on every call (see §6).

## 6. Determinism, retries, operations

- What a script may observe: its `input`, `ctx` (`now`, `timezone`, date helpers), and the sandbox's built-ins.
  `Math.random()` and `Date.now()` / `new Date()` work and are **not** deterministic; `new Date().getTimezoneOffset()`
  reflects the server's zone, not the company's – use `ctx.date`. `WeakRef` / `FinalizationRegistry` exist; their
  timing is unspecified. Nothing else (no clock beyond the date, no randomness source beyond `Math.random`).
- A retried run runs the script again (the engine retries transient failures of OTHER steps, and the same run
  re-executes earlier steps). A script is a pure computation, so it is idempotent by nature – as long as it does not
  depend on `Math.random` / the clock for its result. Recommend `ctx.now` over `Date.now()`; tell authors so.
- **Kill switch**: `ScriptsConfig.enabled` may be a function (e.g. reading an env var or a flag table); it is
  checked on every invoke and in the environment, so turning it off stops all scripts at once without a deploy if
  the function reads runtime state. Disabled → steps fail with `disabled` ("Skrypty są wyłączone w tej aplikacji.").
- **Logging**: record per run `code`, `durationMs`, the company, the rule and the step; alert on `internal`
  (sandbox crashes) and on pool `stats` (`killed`, `crashed`, `rejectedBusy`). `logs` are the author's output –
  show them to the company only.
- **Keep the dependency updated**: watch quickjs-emscripten releases and bellard/quickjs security fixes; upgrading
  is a version bump of both packages (same version) + the test suite. If the project goes unmaintained, the
  fallback with the same architecture is `@jitl/quickjs-ng-wasmfile-release-sync` (quickjs-ng, same API).

## 7. Threat model

**Attacker**: a company admin (or an AI assistant acting for one, possibly prompt-injected by data it read) who can
write any script text, and anyone who can put data into objects a rule reads (customers, form respondents).

**Defended** (each has a named test):

- reaching the host: `process`, `require`, modules (`import`, `import()`), network, file system, environment,
  timers, `WebAssembly`; `constructor.constructor('return process')()` and `Function('return this')()` yield only the
  sandbox's own global;
- data of other companies or other runs: fresh runtime per run, no shared objects, JSON-only boundary;
- denial of service: CPU loops, regex catastrophic backtracking, microtask floods, never-settling promises,
  recursion bombs, memory bombs (`'x'.repeat`, string doubling, array growth, typed arrays), huge or deeply nested
  input/output, log flooding, too many concurrent scripts (bounded pool + queue + timeout); the host's event loop
  stays free (measured);
- host-side prototype pollution through returned values (`__proto__` refused; fresh host objects);
- getters / proxies / `toJSON` on returned values (evaluated in the sandbox, under its limits);
- tampering with sandbox intrinsics to forge output (captured before the script runs);
- template injection into code (`{{` refused at save, at run, and via `declaredSource`).

**Not defended / residual risks:**

- **A QuickJS engine bug** (memory corruption inside the WASM linear memory). WASM confines it to that worker's
  WASM memory, which holds only the current script's data (fresh runtime per run; recycled workers). A bug in the
  WASM runtime of V8 itself (escaping linear memory) would expose the whole process. This is the main residual risk
  and the reason to keep the dependency current.
- **Timing side channels** (`Date.now()`-based measurements, Spectre-class attacks): the sandbox has a clock; the
  process holds other companies' data in the same address space. Low practical risk (no shared secrets reachable
  through the engine's timing), not eliminated.
- **Resource fairness across companies**: the pool is process-wide; one company can occupy the workers (each run
  bounded to ≤ 5 s) and make others' scripts wait or fail as `busy` (retryable). Per-company quotas (runs/hour
  already exist for rules) are the app's job.
- **The static screen** is a convenience (regex), not a defence; it is trivially bypassed and does not need to hold.
- **Worker thread** shares the process: a crash of V8 itself (not of QuickJS) would take the process down.
- **Author-visible engine messages** (`syntax_error`, `script_error`) are shown verbatim (capped at 1000 chars).
- A script may compute wrong results, or leak `input` into its output – it is the company's own code over its own
  data; the rule's next steps decide what to do with it.

**What a stronger boundary would need:** run scripts in a separate process with OS-level confinement – at minimum a
child process with dropped privileges, no network namespace, seccomp, and cgroup CPU/memory limits; better a
separate service (its own Railway service or a microVM/gVisor runtime such as Firecracker, Cloud Run gen2 or
Workers for Platforms) receiving `{ source, input, timezone, limits }` and returning the same result shape. The API
here (`runScript` → result union) is designed so that such a remote runner can replace the pool without touching the
rule format or the runner integration.
