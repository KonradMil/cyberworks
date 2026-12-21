/**
 * A small pool of worker threads that run scripts (server only).
 *
 * - Bounded: at most `workers` scripts run at once; the rest wait in a FIFO queue of at most `maxQueue` entries for
 *   at most `queueTimeoutMs` – then the job fails as `busy` (retryable). Nothing grows without bound.
 * - Hard wall-clock kill: when a worker has not answered `timeMs + killGraceMs` after the job was handed to it (the
 *   sandbox's own interrupt handler normally stops the script at `timeMs`), the worker is terminated and replaced.
 *   This also covers anything the interrupt handler cannot reach (a long native operation, an engine bug).
 * - Recycling: a worker is replaced after `recycleAfter` jobs, after a memory-limit failure (WASM memory never
 *   shrinks) and after anything unexpected (`dirty`), so state can never accumulate across many runs.
 * - Workers are `unref()`-ed: an idle pool never keeps the process alive. Workers get an EMPTY environment
 *   (`env: {}`), no inherited `execArgv` and V8 resource limits – defence in depth; the boundary is QuickJS.
 */
import { Worker } from "node:worker_threads";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOTSTRAP_SOURCE, WORKER_SOURCE } from "./sandbox-source";
import type { ScriptLimits } from "./limits";

export interface ScriptPoolOptions {
  /** Concurrent scripts (worker threads). Default 2. */
  workers?: number;
  /** Most jobs waiting for a worker. Default 50. */
  maxQueue?: number;
  /** Longest wait for a worker. Default 5000 ms. */
  queueTimeoutMs?: number;
  /** Jobs per worker before it is replaced. Default 200. */
  recycleAfter?: number;
  /** Extra time after `timeMs` before the worker is terminated. Default 250 ms. */
  killGraceMs?: number;
  /**
   * Directories from which the worker resolves `quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync`
   * (tried in order, before this module's directory and `process.cwd()`). Set it when the app bundles the kit in a
   * way that moves it away from its node_modules.
   */
  moduleBases?: string[];
}

export interface WorkerJob {
  kind: "run" | "check";
  /** Module text (already wrapped – see screen.ts `toModuleSource`). */
  source: string;
  inputJson: string;
  timezone: string;
  /** ISO instant the run observes as `ctx.now`. */
  now: string;
  limits: ScriptLimits;
  /** Tests only: `false` runs without the sandbox's interrupt handler, so only the host's hard kill can stop it. */
  interrupt?: boolean;
}

export type WorkerReply =
  | { ok: true; outputJson: string; logs: string[]; logDropped?: number }
  | { ok: false; code: string; detail: string | null; logs: string[]; logDropped?: number };

interface Job {
  id: number;
  payload: WorkerJob;
  resolve: (r: WorkerReply) => void;
  queueTimer?: ReturnType<typeof setTimeout>;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  job: Job | null;
  jobs: number;
  killTimer?: ReturnType<typeof setTimeout>;
  dead: boolean;
}

function moduleDir(): string[] {
  try {
    const u = import.meta.url;
    return typeof u === "string" && u.startsWith("file:") ? [dirname(fileURLToPath(u))] : [];
  } catch {
    return [];
  }
}

export class ScriptPool {
  readonly size: number;
  private readonly maxQueue: number;
  private readonly queueTimeoutMs: number;
  private readonly recycleAfter: number;
  private readonly killGraceMs: number;
  private readonly bases: string[];
  private slots: Slot[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  private closed = false;
  private fatal: { message: string; until: number } | null = null;
  /** Counters for monitoring / tests. */
  readonly stats = { started: 0, killed: 0, recycled: 0, crashed: 0, rejectedBusy: 0 };

  constructor(opts: ScriptPoolOptions = {}) {
    this.size = Math.max(1, Math.min(16, Math.floor(opts.workers ?? 2)));
    this.maxQueue = Math.max(0, Math.floor(opts.maxQueue ?? 50));
    this.queueTimeoutMs = Math.max(1, Math.floor(opts.queueTimeoutMs ?? 5000));
    this.recycleAfter = Math.max(1, Math.floor(opts.recycleAfter ?? 200));
    this.killGraceMs = Math.max(0, Math.floor(opts.killGraceMs ?? 250));
    this.bases = [...(opts.moduleBases ?? []), ...moduleDir(), process.cwd()];
  }

  /** Runs one job; never rejects – every failure is a `WorkerReply`. */
  submit(payload: WorkerJob): Promise<WorkerReply> {
    return new Promise<WorkerReply>((resolve) => {
      if (this.closed) return resolve({ ok: false, code: "internal", detail: "script pool closed", logs: [] });
      if (this.fatal && Date.now() < this.fatal.until) return resolve({ ok: false, code: "internal", detail: this.fatal.message, logs: [] });
      if (this.queue.length >= this.maxQueue && !this.idleSlot()) {
        this.stats.rejectedBusy++;
        return resolve({ ok: false, code: "busy", detail: "queue full", logs: [] });
      }
      const job: Job = { id: this.nextId++, payload, resolve };
      job.queueTimer = setTimeout(() => {
        const i = this.queue.indexOf(job);
        if (i >= 0) {
          this.queue.splice(i, 1);
          this.stats.rejectedBusy++;
          resolve({ ok: false, code: "busy", detail: "queue timeout", logs: [] });
        }
      }, this.queueTimeoutMs);
      this.queue.push(job);
      this.pump();
    });
  }

  /** Workers alive, busy, and jobs waiting. */
  load(): { workers: number; busy: number; queued: number } {
    return { workers: this.slots.length, busy: this.slots.filter((s) => s.job).length, queued: this.queue.length };
  }

  /** Terminates all workers; queued jobs fail as `internal`. */
  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.splice(0)) {
      clearTimeout(job.queueTimer);
      job.resolve({ ok: false, code: "internal", detail: "script pool closed", logs: [] });
    }
    await Promise.all(this.slots.map((s) => this.retire(s, { ok: false, code: "internal", detail: "script pool closed", logs: [] })));
  }

  private idleSlot(): Slot | undefined {
    return this.slots.find((s) => s.ready && !s.job && !s.dead);
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const slot = this.idleSlot();
      if (!slot) {
        let starting = this.slots.filter((s) => !s.ready && !s.dead).length;
        while (this.slots.length < this.size && starting < this.queue.length) {
          this.spawn();
          starting++;
        }
        return;
      }
      const job = this.queue.shift()!;
      clearTimeout(job.queueTimer);
      slot.job = job;
      slot.killTimer = setTimeout(() => {
        this.stats.killed++;
        void this.retire(slot, { ok: false, code: "time_limit", detail: "terminated", logs: [] });
      }, job.payload.limits.timeMs + this.killGraceMs);
      slot.worker.postMessage({ ...job.payload, id: job.id });
    }
  }

  private spawn(): void {
    this.stats.started++;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { bases: this.bases, bootstrap: BOOTSTRAP_SOURCE },
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    worker.unref();
    // stdout/stderr are piped (and drained) so nothing from the worker reaches the host's output.
    worker.stdout.resume();
    worker.stderr.resume();
    const slot: Slot = { worker, ready: false, job: null, jobs: 0, dead: false };
    this.slots.push(slot);
    worker.on("message", (m: { type: string; id?: number; reply?: WorkerReply; dirty?: boolean; message?: string }) => {
      if (slot.dead) return;
      if (m.type === "ready") {
        slot.ready = true;
        this.fatal = null;
        this.pump();
      } else if (m.type === "fatal") {
        this.fatal = { message: `script sandbox unavailable: ${m.message ?? "unknown"}`, until: Date.now() + 10_000 };
        for (const job of this.queue.splice(0)) {
          clearTimeout(job.queueTimer);
          job.resolve({ ok: false, code: "internal", detail: this.fatal.message, logs: [] });
        }
        void this.retire(slot, null);
      } else if (m.type === "result" && slot.job && m.id === slot.job.id) {
        const job = slot.job;
        clearTimeout(slot.killTimer);
        slot.job = null;
        slot.jobs++;
        job.resolve(m.reply!);
        if (m.dirty || slot.jobs >= this.recycleAfter) {
          this.stats.recycled++;
          void this.retire(slot, null);
        }
        this.pump();
      }
    });
    const onGone = () => {
      if (slot.dead) return;
      this.stats.crashed++;
      void this.retire(slot, { ok: false, code: "internal", detail: "script worker exited", logs: [] });
    };
    worker.on("error", onGone);
    worker.on("exit", onGone);
  }

  private async retire(slot: Slot, replyForJob: WorkerReply | null): Promise<void> {
    if (slot.dead) return;
    slot.dead = true;
    clearTimeout(slot.killTimer);
    this.slots = this.slots.filter((s) => s !== slot);
    const job = slot.job;
    slot.job = null;
    if (job) job.resolve(replyForJob ?? { ok: false, code: "internal", detail: "script worker retired", logs: [] });
    try {
      await slot.worker.terminate();
    } catch {
      /* already gone */
    }
    if (!this.closed) this.pump();
  }
}
