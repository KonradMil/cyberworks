import { PgBoss, type SendOptions } from "pg-boss";
import type { JobName, JobPayloads } from "./definitions";
import { JOB_NAMES, QUEUE_POLICIES } from "./definitions";

const g = globalThis as unknown as { __boss?: Promise<PgBoss>; __bossStopping?: boolean };

export class BossStoppedError extends Error {
  constructor() {
    super("pg-boss is stopping / stopped in this process – not starting a new instance");
    this.name = "BossStoppedError";
  }
}

/**
 * Shared, started pg-boss instance (lazy). pg-boss keeps its tables in the `pgboss` schema. After `stopBoss()` began,
 * it rejects with `BossStoppedError` instead of silently starting a second instance (a job enqueuing a follow-up
 * while the worker shuts down must fail – pg-boss retries that job later – not keep the process alive).
 */
export function getBoss(): Promise<PgBoss> {
  if (g.__bossStopping) return Promise.reject(new BossStoppedError());
  g.__boss ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const boss = new PgBoss({ connectionString: url, max: 5 });
    boss.on("error", (err) => console.error("[pg-boss]", err));
    await boss.start();
    for (const name of JOB_NAMES) await boss.createQueue(name, { policy: QUEUE_POLICIES[name] });
    return boss;
  })();
  return g.__boss;
}

/** Typed enqueue: `await enqueue("noop", { message: "hi" }, { startAfter: 60 })`. Returns the job id. */
export async function enqueue<N extends JobName>(
  name: N,
  data: JobPayloads[N],
  options?: SendOptions,
): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(name, data as object, options);
}

/**
 * Stops the shared instance: running handlers get `graceMs` to finish (pg-boss then fails their jobs, which are
 * retried later), the pool is closed. Bounded – never waits pg-boss's default 30 s.
 */
export async function stopBoss(opts: { graceMs?: number } = {}) {
  g.__bossStopping = true;
  const pending = g.__boss;
  g.__boss = undefined;
  if (!pending) return;
  const boss = await pending.catch(() => null);
  if (!boss) return;
  await boss.stop({ graceful: true, timeout: Math.max(1000, opts.graceMs ?? 4000) });
}
