/**
 * Job registry: queue name -> payload type. Add new jobs here and register a handler in the worker.
 * Payloads must be JSON-serialisable.
 */
import type { QueuePolicy } from "pg-boss";

export interface JobPayloads {
  /** Evaluates every enabled rule over the recent window and upserts alerts (src/jobs/rules-job.ts). Every minute. */
  "rules.run": Record<string, never>;
  /** Sends the notifications of one alert (plan Task 8). Enqueued for opened and escalated alerts. */
  "alerts.notify": { alertId: string };
}

export type JobName = keyof JobPayloads;

export const JOB_NAMES: ReadonlyArray<JobName> = ["rules.run", "alerts.notify"];

/**
 * Queue policies (pg-boss creates each queue with its policy on start):
 * - `rules.run` – `exclusive`: at most one job queued or active, so a slow run never overlaps the next minute's
 *   (the extra scheduled job is simply not created).
 * - `alerts.notify` – `short` with `singletonKey` = alert id: at most one queued notification per alert; the
 *   handler reads the alert's current severity, so a second enqueue while one is still waiting adds nothing.
 */
export const QUEUE_POLICIES: Readonly<Record<JobName, QueuePolicy>> = {
  "rules.run": "exclusive",
  "alerts.notify": "short",
};

/** Cron of `rules.run` (every minute, UTC). */
export const RULES_RUN_CRON = "* * * * *";
