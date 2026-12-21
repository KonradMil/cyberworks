/**
 * Script step of the automations ("Skrypty", plan stage 13): the company's own JavaScript as a step of a rule,
 * run in a QuickJS-WASM sandbox inside a pool of worker threads. SERVER ONLY (worker_threads) – deliberately not
 * re-exported from `automations/index.ts`, which client components import. Design, limits and threat model:
 * `docs/script-step.md`.
 *
 * - limits.ts         defaults, maxima, `resolveLimits`
 * - texts.ts          Polish messages and schema titles
 * - screen.ts         save-time static checks (size, `{{`, forbidden constructs) – advisory, not the boundary
 * - json.ts           the JSON boundary (in and out), size / depth caps, no `__proto__`
 * - sandbox-source.ts the in-sandbox bootstrap and the worker body (plain JS strings)
 * - pool.ts           bounded worker pool: queue, queue timeout, hard kill, recycling
 * - run.ts            `runScript`, `validateScript`
 * - step.ts           the rule step `mikroapps.script.run`: schema, action info, issues, feature flag, invoke
 */
export * from "./limits";
export * from "./texts";
export * from "./screen";
export * from "./json";
export * from "./pool";
export * from "./run";
export * from "./step";
