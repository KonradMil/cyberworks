/** Background worker entry point: `pnpm worker`. Runs as a separate process next to the web app. */
import "dotenv/config";
import { closeDb } from "@/db/client";
import { notifyAlert } from "@/server/notify/alerts";
import { missingNotifyEnv, notifyEnvError, smsRecipientsExist, smsWorksEnvWarning } from "@/server/notify/config";
import { smsTransport } from "@/server/notify/smsworks";
import { sendDigest } from "@/server/notify/digest";
import { getBoss, stopBoss } from "./boss";
import { DIGEST_CRON, DIGEST_TZ, NOTIFY_RETRY, RETENTION_CRON, RETENTION_TZ, RULES_RUN_CRON } from "./definitions";
import { runRetention } from "./retention-job";
import { runRulesJob } from "./rules-job";
import { installShutdown } from "./shutdown";

async function main() {
  // Refuse to start without the notification settings: alerts would otherwise reach nobody, silently.
  const sms = await smsRecipientsExist();
  const startupError = notifyEnvError(missingNotifyEnv(process.env, { sms }));
  if (startupError) {
    console.error(startupError);
    await closeDb();
    process.exit(1);
  }
  // SMSAPI_TOKEN stays required with SMS_TRANSPORT=smsworks: it is the fallback when SmsWorks or the portal is down.
  const smsWorksWarning = smsWorksEnvWarning(process.env, { sms });
  if (smsWorksWarning) console.warn(smsWorksWarning);
  console.log(`[worker] alert SMS transport: ${smsTransport() === "smsworks" ? "SmsWorks (fallback: SMSAPI)" : "SMSAPI"}`);

  const boss = await getBoss();

  // `rules.run`: queue policy `exclusive` (definitions.ts) – a run still going when the next minute fires makes
  // pg-boss skip that minute's job, so runs never overlap. The handler takes one job at a time.
  // Ends with the lost-enqueue sweep of unnotified alerts (rules-job.ts, ruling R14).
  await boss.work("rules.run", { batchSize: 1 }, async () => {
    const result = await runRulesJob();
    if (result.errors.length > 0) console.warn(`[worker] rules.run ${result.runId}: ${result.errors.length} rule(s) failed`);
  });
  await boss.schedule("rules.run", RULES_RUN_CRON, {}, { singletonKey: "rules.run" });

  // `alerts.notify`: one job at a time in this (single) worker process, so two jobs of one alert never send in
  // parallel. A retryable SMTP/SMSAPI failure throws and pg-boss retries (NOTIFY_RETRY on each job).
  await boss.work<{ alertId: string }>("alerts.notify", { batchSize: 1, localConcurrency: 1 }, async ([job]) => {
    const result = await notifyAlert(job!.data.alertId);
    if (result.status === "sent") {
      console.log(`[worker] alerts.notify ${job!.data.alertId}: e-mails ${result.emails}, SMS ${result.sms}`);
    }
  });

  // `digest.send`: 07:00 Warsaw time (DST handled by pg-boss's `tz`); a 07:00 missed while the worker was down is
  // sent once when it comes back. The period is computed in the handler (digest.ts).
  await boss.work("digest.send", { batchSize: 1 }, async () => {
    const result = await sendDigest();
    console.log(`[worker] digest.send: ${result.status}, e-mails ${result.emails}`);
  });
  await boss.schedule("digest.send", DIGEST_CRON, {}, { tz: DIGEST_TZ, missed: "once", ...NOTIFY_RETRY });

  // `retention.run`: 03:30 Warsaw time, one pass at a time (`exclusive`); a failed pass throws and runs again the next
  // day (every step is idempotent). A 03:30 missed while the worker was down runs once when it comes back.
  await boss.work("retention.run", { batchSize: 1 }, async () => {
    const result = await runRetention();
    console.log(`[worker] retention.run: ${JSON.stringify(result)}`);
  });
  await boss.schedule("retention.run", RETENTION_CRON, {}, { tz: RETENTION_TZ, missed: "once" });

  console.log(
    "[worker] pg-boss started: rules.run every minute, alerts.notify, digest.send at 07:00 and retention.run at 03:30 Europe/Warsaw",
  );
}

// Installed before anything starts, so a signal during startup is handled too (see shutdown.ts for the why).
installShutdown({
  stopBoss: (graceMs) => stopBoss({ graceMs }),
  closeResources: closeDb,
  exit: (code) => process.exit(code),
});

main().catch((err) => {
  console.error("[worker] fatal", err);
  process.exit(1);
});
