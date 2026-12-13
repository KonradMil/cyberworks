/**
 * Graceful-but-bounded shutdown of the worker process (SIGTERM / SIGINT).
 *
 * Why this exists: `boss.stop({ graceful: true })` waits for in-flight job handlers up to pg-boss's DEFAULT timeout
 * of 30 s (measured: 30 034 ms with one handler waiting on I/O – e.g. a directory or SMTP call against a hanging
 * peer), and the old handler had no deadline at all, so the worker looked hung after Ctrl-C / `docker stop` and was
 * killed with -9 (which leaves pg-boss jobs "active" until their expiry). Now:
 * - the first signal stops pg-boss with a short grace (`graceMs`, default 4 s – running handlers get that long to
 *   finish; pg-boss then fails their jobs so they are retried), closes the database pool and exits 0;
 * - a hard deadline (`hardMs`, default 8 s) exits with code 1 whatever is still pending;
 * - a second signal exits immediately (code 130 / 143) – except one arriving within `duplicateMs` (500 ms) of the
 *   first: under `pnpm worker` (tsx) a terminal Ctrl-C reaches the process twice (TTY process group + tsx's relay).
 * While stopping, `getBoss()` refuses to start a NEW pg-boss instance (a handler enqueuing a follow-up during the
 * stop used to start a fresh instance with its own pool and timers – see boss.ts).
 */

export interface ShutdownDeps {
  /** Stops pg-boss (bounded by `graceMs`). */
  stopBoss: (graceMs: number) => Promise<void>;
  /** Closes other resources (database pool …). */
  closeResources?: () => Promise<void>;
  exit: (code: number) => void;
  log?: (message: string) => void;
  graceMs?: number;
  hardMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  now?: () => number;
  duplicateMs?: number;
}

const SIGNAL_EXIT: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/** Returns the signal handler; `installShutdown` wires it to the process. */
export function createShutdown(deps: ShutdownDeps): (signal: string) => Promise<void> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const graceMs = deps.graceMs ?? 4_000;
  const hardMs = deps.hardMs ?? 8_000;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref());
  const now = deps.now ?? Date.now;
  const duplicateMs = deps.duplicateMs ?? 500;
  let stopping = false;
  let firstAt = 0;
  let exited = false;
  const exit = (code: number) => {
    if (exited) return;
    exited = true;
    deps.exit(code);
  };

  return async (signal: string) => {
    if (stopping) {
      if (now() - firstAt < duplicateMs) return;
      log(`[worker] ${signal} received again – exiting now`);
      exit(SIGNAL_EXIT[signal] ?? 1);
      return;
    }
    stopping = true;
    firstAt = now();
    log(`[worker] ${signal} received, stopping (grace ${graceMs} ms)…`);
    setTimer(() => {
      log(`[worker] still stopping after ${hardMs} ms – exiting`);
      exit(1);
    }, hardMs);
    try {
      await deps.stopBoss(graceMs);
      await deps.closeResources?.();
      log("[worker] stopped");
      exit(0);
    } catch (err) {
      log(`[worker] error while stopping: ${err instanceof Error ? err.message : String(err)}`);
      exit(1);
    }
  };
}

export function installShutdown(deps: ShutdownDeps, proc: NodeJS.Process = process): void {
  const handler = createShutdown(deps);
  proc.on("SIGINT", () => void handler("SIGINT"));
  proc.on("SIGTERM", () => void handler("SIGTERM"));
}
