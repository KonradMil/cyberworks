/**
 * The cross-app rules of running automations – standalone and dependency-free, so apps with their own engines
 * (KanbanWorks, TableWorks) use exactly the same classification, retry, idempotency-key and causation rules:
 *
 * - classification of a step's answer (contract §3.5–3.6): 200 → done; 429, 5xx, `409 idempotency_in_progress`,
 *   transport → retryable; every other answer (4xx) → final; `userMessage` kept apart from the developer `message`;
 * - backoff of a retried run: 1 min, 5 min, 15 min, 1 h; a run not done 20 h after its first attempt expires (the
 *   targets keep idempotency records 24 h);
 * - idempotency key per (run, step) `<run id>-<step index>`, stable across retries; after a manual retry of a
 *   refusal the target stored, steps from the refused one get `-r<generation>`;
 * - causation: an event-triggered run carries (event root or the event's id, event depth + 1); depth already 8 →
 *   the rule does not run (`loop_guard`); a run without an event (schedule, button) starts a NEW chain rooted at the
 *   run itself, depth 1 (a press made under a chain continues it one level deeper).
 */
import type { InvokeResult, StepRecord } from "../../automations";
import type { PlatformEventCausation } from "../db";

/** = contract §5: the hub drops chains deeper than 8; a rule does not run for an event of depth 8. */
export const LOOP_GUARD_DEPTH = 8;
export const RUN_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** A run still not done this long after its first attempt fails (`expired`); also the manual-retry window. */
export const EXPIRE_AFTER_MS = 20 * 3600_000;
/** Lease of a claimed run; an expired lease (crashed worker) is taken over. */
export const RUN_LEASE_MS = 5 * 60_000;
/** Late schedule firings run only within this window; older ones are logged as skipped. */
export const CATCH_UP_HOURS = 6;

/** `event.type` of runs started by a schedule / a button (never an event type – those have three segments). */
export const SCHEDULE_RUN = "schedule";
export const BUTTON_RUN = "button";

export const runBackoffMs = (attempts: number) => RUN_BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), RUN_BACKOFF_MS.length - 1)]!;

export interface RetryGeneration {
  generation: number;
  fromStep: number | null;
}

/** `<run id>-<step index>`, or `-r<generation>` for steps from the refused one after a manual retry. */
export const stepIdempotencyKey = (runId: string, index: number, retry?: RetryGeneration) =>
  retry && retry.generation > 0 && retry.fromStep !== null && index >= retry.fromStep ? `${runId}-${index}-r${retry.generation}` : `${runId}-${index}`;

/** A refusal the target stored under the key (§3.5: 400, 404, 409 conflict, 422) – nothing changed there. */
export function storedRefusal(s: Pick<StepRecord, "httpStatus" | "error"> | undefined): boolean {
  const st = s?.httpStatus;
  return typeof st === "number" && (st === 400 || st === 404 || st === 422 || (st === 409 && s?.error === "conflict"));
}

export interface ErrorBody {
  error: string;
  message: string;
  userMessage?: string;
  details?: Array<{ path: string; message: string }>;
}

/** The contract error body (§3.6) of an answer, tolerant of anything. */
export function errorBody(body: unknown): ErrorBody {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const details = Array.isArray(b.details)
    ? (b.details as Array<Record<string, unknown>>).map((d) => ({ path: String(d.path ?? ""), message: String(d.message ?? "") }))
    : undefined;
  const userMessage = typeof b.userMessage === "string" && b.userMessage.trim() ? b.userMessage.trim() : undefined;
  return {
    error: typeof b.error === "string" ? b.error : "error",
    message: typeof b.message === "string" ? b.message : "",
    ...(userMessage ? { userMessage } : {}),
    ...(details ? { details } : {}),
  };
}

/** An action's HTTP answer → the engine's step result. */
export function classify(status: number, body: unknown, replayed: boolean): InvokeResult {
  if (status === 200) {
    const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
    return { ok: true, status, output: data ?? null, replayed };
  }
  const e = errorBody(body);
  const retryable = status === 429 || status >= 500 || (status === 409 && e.error === "idempotency_in_progress");
  return { ok: false, retryable, status, ...e };
}

/** Causation of a run triggered by an event (and whether the loop guard stops it). */
export function eventRunCausation(event: { id: string; causation: PlatformEventCausation | null }): { causation: PlatformEventCausation; loop: boolean } {
  const depth = event.causation?.depth ?? 0;
  const root = event.causation?.root ?? event.id;
  const loop = depth >= LOOP_GUARD_DEPTH;
  return { causation: loop ? { root, depth } : { root, depth: depth + 1 }, loop };
}

/** Causation of a run without an event: a new chain rooted at the run, or the press's own chain one level deeper. */
export function ownRunCausation(runId: string, under?: PlatformEventCausation | null): PlatformEventCausation {
  return under ? { root: under.root, depth: under.depth + 1 } : { root: runId, depth: 1 };
}

/** The `Mikroapps-Causation` value a run sends with its steps (already depth + 1 of its trigger). */
export const causationHeader = (c: PlatformEventCausation) => `${c.root};${c.depth}`;

/** Final decision for a transient failure of attempt `attempts` out of `maxAttempts`. */
export const retryOrFail = (attempts: number, maxAttempts: number): "pending" | "failed" => (attempts < maxAttempts ? "pending" : "failed");
