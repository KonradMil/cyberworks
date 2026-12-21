/**
 * The webhook inbox (`POST /api/mikroapps/webhook`, integration guide §11, contract §5.2) – the part KanbanWorks,
 * TableWorks and the others implement identically:
 *
 * 1. `receive(rawBody, signatureHeader)`: signature + timestamp over the raw body (§11.3) → 401; not an envelope →
 *    400; stored in the app's inbox table keyed by the event id (a repeated id is answered 200 and never applied
 *    twice) → 200, and `enqueue(eventId)` hands it to the app's job queue (failure → 503 so the portal retries).
 *    Unknown types / versions are stored as `ignored` and answered 200 (the catalogue grows). Platform events of OTHER
 *    apps are accepted only when the manifest subscribes to them and the event's `source` owns its type.
 * 2. `process(eventId, handlers)` (the job): the row is locked, the handler runs, and the row is marked processed in
 *    the SAME transaction – exactly once. Portal lifecycle events (organization.*, membership.*, user.*) go to the
 *    app's `lifecycle` handler (its own reactions: tenancy, members). Platform events are dispatched to every
 *    registered handler whose pattern matches (`type`, `{app}.*`, `*`) under the reaction's causation – the event's
 *    chain one level deeper (`causationAfter`, root = the event id for a first event); a chain already at depth 8 is
 *    not reacted to (`too_deep`). Work a handler wants AFTER commit (enqueue runs, follow-up jobs) it returns as
 *    `after`. A failing handler rolls back, the attempt and error are recorded and the error is rethrown (the queue
 *    retries); `stuck()` lists rows whose job was lost.
 *
 * Payloads are cleared once processed (they may contain names and e-mails). Logs carry ids, types and outcomes only.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod";
import { column, type AnyPgDatabase, type KeyedTable } from "../db";
import { isSubscribed } from "../manifest";
import { causationAfter, withCausation, type PlatformEventCausation } from "./causation";
import { readTextCapped } from "../request";
import { verifySignature } from "./signature";

export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
export const LIFECYCLE_VERSION = 1;

/** The inbox table: TS keys id, type, version, occurredAt, payload, receivedAt, processedAt, outcome, attempts, lastError. */
export interface InboxTableSpec {
  table: KeyedTable;
}

/** `mikroapps_events` as KanbanWorks / TableWorks have it. */
export function mikroappsEventsTable(name = "mikroapps_events") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey(),
      type: text().notNull(),
      version: integer().notNull(),
      occurredAt: timestamp({ withTimezone: true }).notNull(),
      /** Cleared once processed (may contain names / e-mails). */
      payload: jsonb().$type<Record<string, unknown>>(),
      receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      processedAt: timestamp({ withTimezone: true }),
      outcome: text(),
      attempts: integer().notNull().default(0),
      lastError: text(),
    },
    (t) => [index(`${name}_unprocessed_idx`).on(t.receivedAt).where(sql`${t.processedAt} is null`)],
  );
}

export function mikroappsEventsSql(name = "mikroapps_events"): string {
  return `
create table if not exists ${name} (
  id uuid primary key,
  type text not null,
  version integer not null,
  occurred_at timestamptz not null,
  payload jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text,
  attempts integer not null default 0,
  last_error text
);
create index if not exists ${name}_unprocessed_idx on ${name} (received_at) where processed_at is null;
`;
}

const uuidS = z.uuid();
const isoDate = z.iso.datetime({ offset: true });
const REF = /^mikroapps:\/\/[a-z][a-z0-9_-]*\/[a-z][a-z0-9_]*\/[A-Za-z0-9_-]{1,128}$/;

/** Every webhook body (§11.2). */
export const webhookEnvelopeSchema = z.object({
  id: uuidS,
  type: z.string().min(1).max(150),
  version: z.number().int().positive(),
  occurredAt: isoDate,
  data: z.record(z.string(), z.unknown()),
});

/** A platform event of another app (§5, delivered per §5.2). */
export const platformEventEnvelopeSchema = z.object({
  id: uuidS,
  type: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_]*){2,4}$/)
    .max(150),
  version: z.number().int().positive(),
  occurredAt: isoDate,
  source: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*$/)
    .max(60),
  organizationId: uuidS,
  subject: z.string().max(300).regex(REF),
  causation: z.object({ root: uuidS, depth: z.number().int().min(0).max(8) }).nullish(),
  data: z.object({ fields: z.record(z.string(), z.unknown()).default({}) }).loose(),
});

/** What a platform-event handler receives. */
export interface InboundPlatformEvent {
  id: string;
  type: string;
  version: number;
  occurredAt: Date;
  source: string;
  organizationId: string;
  subject: string;
  /** As the event carried it (null = a first event: root = its own id, depth 0). */
  causation: PlatformEventCausation | null;
  fields: Record<string, unknown>;
}

/** A portal lifecycle event (§11.2: organization.*, membership.*, user.*). */
export interface LifecycleEvent {
  id: string;
  type: string;
  version: number;
  occurredAt: Date;
  data: Record<string, unknown>;
}

export interface HandlerResult {
  outcome: string;
  /** Runs after the inbox row is committed as processed; failures are logged only. */
  after?: () => Promise<void> | void;
}

export type PlatformEventHandler = (tx: AnyPgDatabase, event: InboundPlatformEvent, reaction: { causation: PlatformEventCausation }) => Promise<HandlerResult | string | void>;
export type LifecycleHandler = (tx: AnyPgDatabase, event: LifecycleEvent) => Promise<HandlerResult>;

export interface ReceiveResult {
  status: 200 | 400 | 401 | 413 | 500 | 503;
  body: Record<string, unknown>;
  outcome: string;
  eventId?: string;
  type?: string;
}

export type ProcessOutcome = { status: "processed"; outcome: string } | { status: "already_processed" } | { status: "not_found" };

export interface WebhookInboxOptions {
  db: AnyPgDatabase;
  inbox: InboxTableSpec;
  /** This app's key: its own platform events are never accepted back. */
  ownApp: string;
  /** Configured secrets (current first); a function so a rotation needs no restart. */
  secrets: () => readonly string[];
  /** Manifest `subscriptions` (types or `{app}.*`). */
  subscriptions: readonly string[];
  /** Portal lifecycle types the app handles (version 1); everything else that is not a subscribed platform event is ignored. */
  lifecycleTypes: readonly string[];
  /** Hand the stored event to the job queue (one job per id; idempotent). Without it, call `process` yourself. */
  enqueue?: (eventId: string) => Promise<void>;
  /**
   * An event already at causation depth 8 is not reacted to (§3.5 loop guard) – no platform handler runs. This hook
   * runs instead (in the processing transaction, NOT under `withCausation`), so the app can log "skipped: loop" on the
   * rules the event would have triggered. Its outcome (default `too_deep`) is stored.
   */
  onTooDeep?: (tx: AnyPgDatabase, event: InboundPlatformEvent) => Promise<HandlerResult | string | void>;
  /** Unix seconds. */
  nowS?: () => number;
  log?: (msg: string) => void;
}

type Row = { id: string; type: string; version: number; occurredAt: Date; payload: Record<string, unknown> | null; processedAt: Date | null };

export function createWebhookInbox(opts: WebhookInboxOptions) {
  const t = opts.inbox.table;
  const c = (k: string) => column(t, k);
  const log = opts.log ?? ((m: string) => console.warn(m));

  /** Step 1: verify, store idempotently, enqueue. Never processes. */
  async function receive(rawBody: string, signatureHeader: string | null): Promise<ReceiveResult> {
    const secrets = opts.secrets();
    if (secrets.length === 0) return { status: 500, body: { error: "not_configured" }, outcome: "no_secret_configured" };
    if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) return { status: 413, body: { error: "too_large" }, outcome: "too_large" };
    const check = verifySignature(rawBody, signatureHeader, secrets, opts.nowS?.());
    if (!check.ok) return { status: 401, body: { error: "invalid_signature" }, outcome: `signature_${check.reason}` };

    let raw: unknown;
    let envelope: z.infer<typeof webhookEnvelopeSchema>;
    try {
      raw = JSON.parse(rawBody);
      envelope = webhookEnvelopeSchema.parse(raw);
    } catch {
      return { status: 400, body: { error: "invalid_envelope" }, outcome: "invalid_envelope" };
    }
    let payload: Record<string, unknown> | null = null;
    let known = false;
    if (opts.lifecycleTypes.includes(envelope.type)) {
      known = envelope.version === LIFECYCLE_VERSION;
      payload = known ? envelope.data : null;
    } else if (isSubscribed(opts.subscriptions, envelope.type)) {
      const p = platformEventEnvelopeSchema.safeParse(raw);
      if (p.success && p.data.source !== opts.ownApp && p.data.type.startsWith(`${p.data.source}.`)) {
        known = true;
        payload = {
          platform: true,
          source: p.data.source,
          organizationId: p.data.organizationId,
          subject: p.data.subject,
          causation: p.data.causation ?? null,
          fields: p.data.data.fields,
        };
      }
    }
    const [inserted] = (await opts.db
      .insert(t)
      .values({
        id: envelope.id,
        type: envelope.type.slice(0, 150),
        version: envelope.version,
        occurredAt: new Date(envelope.occurredAt),
        payload,
        ...(known ? {} : { processedAt: new Date(), outcome: "ignored" }),
      } as never)
      .onConflictDoNothing()
      .returning({ id: c("id") })) as Array<{ id: string }>;
    const base = { eventId: envelope.id, type: envelope.type };
    if (!known) return { ...base, status: 200, body: { ok: true, ignored: true }, outcome: inserted ? "ignored" : "duplicate" };

    let needsJob = !!inserted;
    if (!inserted) {
      const [existing] = (await opts.db.select({ processedAt: c("processedAt") }).from(t).where(eq(c("id"), envelope.id))) as Array<{ processedAt: Date | null }>;
      needsJob = !existing?.processedAt;
    }
    if (needsJob && opts.enqueue) {
      try {
        await opts.enqueue(envelope.id);
      } catch (err) {
        return { ...base, status: 503, body: { error: "try_again" }, outcome: `enqueue_failed: ${(err as Error).message}` };
      }
    }
    return { ...base, status: 200, body: { ok: true, ...(inserted ? {} : { duplicate: true }) }, outcome: inserted ? "accepted" : "duplicate" };
  }

  /** Handlers of platform events: by exact type, `{app}.*` or `*`. */
  const platformHandlers: Array<{ pattern: string; handle: PlatformEventHandler }> = [];
  function onPlatformEvent(pattern: string, handle: PlatformEventHandler): void {
    platformHandlers.push({ pattern, handle });
  }
  const matches = (pattern: string, type: string) => pattern === "*" || pattern === type || (pattern.endsWith(".*") && type.startsWith(pattern.slice(0, -1)));

  /** Step 2 (the job): exactly-once processing. Throws on failure (the queue retries). */
  async function process(
    eventId: string,
    handlers: { lifecycle?: LifecycleHandler; onTooDeep?: WebhookInboxOptions["onTooDeep"] } = {},
  ): Promise<ProcessOutcome> {
    const after: Array<() => Promise<void> | void> = [];
    let result: ProcessOutcome;
    try {
      result = await opts.db.transaction(async (tx) => {
        const [row] = (await tx.select().from(t).where(eq(c("id"), eventId)).for("update").limit(1)) as Row[];
        if (!row) return { status: "not_found" } as const;
        if (row.processedAt) return { status: "already_processed" } as const;
        let outcome: string;
        const p = row.payload as Record<string, unknown> | null;
        if (p?.platform === true) {
          const event: InboundPlatformEvent = {
            id: row.id,
            type: row.type,
            version: row.version,
            occurredAt: row.occurredAt,
            source: String(p.source),
            organizationId: String(p.organizationId),
            subject: String(p.subject),
            causation: (p.causation as PlatformEventCausation | null) ?? null,
            fields: (p.fields as Record<string, unknown>) ?? {},
          };
          const reaction = causationAfter(event);
          const matching = platformHandlers.filter((h) => matches(h.pattern, row.type));
          if (!reaction) {
            const hook = handlers.onTooDeep ?? opts.onTooDeep;
            const r = hook ? await hook(tx, event) : undefined;
            if (typeof r === "string") outcome = r || "too_deep";
            else if (r) {
              outcome = r.outcome || "too_deep";
              if (r.after) after.push(r.after);
            } else outcome = "too_deep";
          }
          else if (matching.length === 0) outcome = "no_handler";
          else {
            const outs: string[] = [];
            for (const h of matching) {
              const r = await withCausation(reaction, () => h.handle(tx, event, { causation: reaction }));
              if (typeof r === "string") outs.push(r);
              else if (r) {
                outs.push(r.outcome);
                if (r.after) after.push(r.after);
              }
            }
            outcome = outs.join(";") || "handled";
          }
        } else if (handlers.lifecycle) {
          const r = await handlers.lifecycle(tx, { id: row.id, type: row.type, version: row.version, occurredAt: row.occurredAt, data: p ?? {} });
          outcome = r.outcome;
          if (r.after) after.push(r.after);
        } else {
          outcome = "no_handler";
        }
        await tx
          .update(t)
          .set({ processedAt: sql`now()`, outcome: outcome.slice(0, 200), payload: null, attempts: sql`${c("attempts")} + 1`, lastError: null } as never)
          .where(eq(c("id"), eventId));
        return { status: "processed", outcome } as const;
      });
    } catch (err) {
      await opts.db
        .update(t)
        .set({ attempts: sql`${c("attempts")} + 1`, lastError: (err as Error).message.slice(0, 300) } as never)
        .where(eq(c("id"), eventId));
      throw err;
    }
    for (const fn of after) {
      try {
        await fn();
      } catch (e) {
        log(`[mikroapps.inbox] ${eventId}: after-commit step failed: ${(e as Error).message}`);
      }
    }
    return result;
  }

  /** Unprocessed events older than `minutes` (their job was lost) – re-enqueue them from a periodic job. */
  async function stuck(minutes = 30, limit = 500): Promise<string[]> {
    const rows = (await opts.db
      .select({ id: c("id") })
      .from(t)
      .where(and(isNull(c("processedAt")), lt(c("receivedAt"), sql`now() - make_interval(mins => ${minutes})`)))
      .limit(limit)) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /** Retention: processed rows older than `days` (longer than the portal's ≈ 24 h retry window). */
  async function cleanup(days = 14): Promise<number> {
    const rows = await opts.db
      .delete(t)
      .where(and(sql`${c("processedAt")} is not null`, lt(c("processedAt"), sql`now() - make_interval(days => ${days})`)))
      .returning({ id: c("id") });
    return rows.length;
  }

  return { receive, process, onPlatformEvent, stuck, cleanup };
}

export type WebhookInbox = ReturnType<typeof createWebhookInbox>;

/** A Next.js route handler over the inbox (answers fast; processing happens in the job). */
export function webhookRoute(inbox: () => WebhookInbox, log: (r: ReceiveResult) => void = () => {}) {
  return async (req: Request): Promise<Response> => {
    // Capped read: a chunked request has no Content-Length, so `req.text()` would buffer any size before `receive`
    // could refuse it.
    const raw = await readTextCapped(req, MAX_WEBHOOK_BODY_BYTES);
    const r: ReceiveResult =
      raw === null ? { status: 413, body: { error: "too_large" }, outcome: "too_large" } : await inbox().receive(raw, req.headers.get("mikroapps-signature"));
    log(r);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  };
}
