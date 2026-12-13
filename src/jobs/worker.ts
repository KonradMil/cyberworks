/** Background worker entry point: `pnpm worker`. Runs as a separate process next to the web app. */
import "dotenv/config";
import { closeDb } from "@/db/client";
import { getBoss, stopBoss } from "./boss";
import { RULES_RUN_CRON } from "./definitions";
import { runRules } from "./rules-job";
import { installShutdown } from "./shutdown";

async function main() {
  const boss = await getBoss();

  // `rules.run`: queue policy `exclusive` (definitions.ts) – a run still going when the next minute fires makes
  // pg-boss skip that minute's job, so runs never overlap. The handler takes one job at a time.
  await boss.work("rules.run", { batchSize: 1 }, async () => {
    const result = await runRules();
    if (result.errors.length > 0) console.warn(`[worker] rules.run ${result.runId}: ${result.errors.length} rule(s) failed`);
  });
  await boss.schedule("rules.run", RULES_RUN_CRON, {}, { singletonKey: "rules.run" });

  // `alerts.notify` is handled from plan Task 8; jobs wait in the queue until then.
  console.log("[worker] pg-boss started: rules.run every minute");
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
