/**
 * Automation engine core ("automatyzacje", extension point `automation`, docs/plan-platforma-danych-i-mcp.md §7,
 * stage 10). Pure and app-independent – no database, no I/O, no imports from the hosting app – so it moves to the
 * shared `app-kit` package unchanged and serves every micro-app:
 *
 * - definition.ts   the public rule format (version 1, zod) and limits;
 * - template.ts     `{{path | formatter}}` placeholders: parsing and rendering;
 * - conditions.ts   condition evaluation;
 * - json-schema.ts  the JSON Schema subset for action inputs, and value descriptions for the editor;
 * - schedule.ts     schedule triggers: local time in the company's zone (DST), recurrence, relative dates, selections;
 * - validate.ts     a rule against the company's environment (triggers, fields, actions);
 * - engine.ts       running a rule (conditions → render → validate → invoke) and the dry run.
 *
 * The hosting app (Bookworks: src/server/automations/) stores rules and runs, enqueues runs with its events,
 * invokes actions and builds the environment.
 */
export * from "./conditions";
export * from "./definition";
export * from "./engine";
export * from "./json-schema";
export * from "./schedule";
export * from "./template";
export * from "./validate";
