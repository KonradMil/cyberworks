/** Platform actions (contract §3.5): definitions, registry, execution with idempotency and causation. */
export * from "./types";
export * from "./validation";
export * from "./idempotency";
export * from "./registry";
export { executeAction, DEFAULT_MAX_BODY_BYTES, type ExecuteDeps, type ActionSucceeded } from "./execute";
