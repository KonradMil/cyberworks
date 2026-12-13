/** Background worker entry point: `pnpm worker`. Runs as a separate process next to the web app. */
import "dotenv/config";
import { closeDb } from "@/db/client";
import { getBoss, stopBoss } from "./boss";
import { installShutdown } from "./shutdown";

async function main() {
  await getBoss();
  // No jobs yet: plan Task 7 registers `rules.run` (and later tasks their own) here.
  console.log("[worker] pg-boss started, no queues yet");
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
