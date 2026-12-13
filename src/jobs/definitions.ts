/**
 * Job registry: queue name -> payload type. Add new jobs here and register a handler in the worker.
 * Payloads must be JSON-serialisable.
 */

// Empty until the first job (plan Task 7: `rules.run`).
export type JobPayloads = Record<never, never>;

export type JobName = keyof JobPayloads;

export const JOB_NAMES: ReadonlyArray<JobName> = [];
