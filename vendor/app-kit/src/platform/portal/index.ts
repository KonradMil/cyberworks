/**
 * Portal services for apps (contract §5a), app → app tokens (§2 item 3) and reading / calling other apps (§3.2–3.5).
 * Self-contained: no app-specific imports. Wire ONE client per process with `globalSingleton`.
 */
export * from "./types";
export * from "./errors";
export * from "./app-api";
export * from "./client";
