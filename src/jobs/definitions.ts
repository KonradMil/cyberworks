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
  /** Morning digest e-mail (src/server/notify/digest.ts). Daily at 07:00 Europe/Warsaw. */
  "digest.send": Record<string, never>;
  /** Retention policy (src/jobs/retention-job.ts). Daily at 03:30 Europe/Warsaw. */
  "retention.run": Record<string, never>;
}

export type JobName = keyof JobPayloads;

export const JOB_NAMES: ReadonlyArray<JobName> = ["rules.run", "alerts.notify", "digest.send", "retention.run"];

/**
 * Queue policies (pg-boss creates each queue with its policy on start):
 * - `rules.run` – `exclusive`: at most one job queued or active, so a slow run never overlaps the next minute's
 *   (the extra scheduled job is simply not created).
 * - `alerts.notify` – `short` with `singletonKey` = alert id: at most one queued notification per alert; the
 *   handler reads the alert's current severity, so a second enqueue while one is still waiting adds nothing.
 * - `digest.send` – `exclusive`: one digest at a time; a duplicate cron firing never mails twice in parallel.
 * - `retention.run` – `exclusive`: one retention pass at a time; a slow pass never overlaps the next day's.
 */
export const QUEUE_POLICIES: Readonly<Record<JobName, QueuePolicy>> = {
  "rules.run": "exclusive",
  "alerts.notify": "short",
  "digest.send": "exclusive",
  "retention.run": "exclusive",
};

/**
 * Retries of a failed notification or digest (a retryable SMTP/SMSAPI failure throws): 5 more tries with
 * exponential backoff from 30 s (≈ 30 s, 1, 2, 4, 8 min).
 */
export const NOTIFY_RETRY = { retryLimit: 5, retryDelay: 30, retryBackoff: true } as const;

/** Cron of `digest.send`, evaluated in {@link DIGEST_TZ} (pg-boss `schedule` option `tz`). */
export const DIGEST_CRON = "0 7 * * *";
export const DIGEST_TZ = "Europe/Warsaw";

/** Cron of `rules.run` (every minute, UTC). */
export const RULES_RUN_CRON = "* * * * *";

/** Cron of `retention.run`, evaluated in {@link RETENTION_TZ}. */
export const RETENTION_CRON = "30 3 * * *";
export const RETENTION_TZ = "Europe/Warsaw";
