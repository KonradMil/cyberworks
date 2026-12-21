/**
 * Writing platform events to the outbox (contract §5) – the ONE way to emit:
 *
 *   const events = createEventEmitter({ catalog, outbox, isOperational, afterInsert });
 *   await events.emit(tx, tenantId, "bookworks.booking.created", booking.id, fields);
 *
 * - `tx` must be the transaction (or savepoint) that makes the business change: the row commits or rolls back with
 *   it. A non-transactional handle is refused (programming error), so an event can never outlive a rolled-back change.
 * - `fields` are validated against the catalogue (strict): an undeclared field – e.g. personal data – throws and rolls
 *   the change back instead of leaking.
 * - Tenancy: nothing is emitted for a non-operational tenant (the app's own `isOperational`). The change stays local.
 * - `causation`: `undefined` = the surrounding `withCausation` (a platform action called with `Mikroapps-Causation`);
 *   explicit `null` = none (a change made by a person, an API key, a job – the portal fills root = own id, depth 0);
 *   a value = the triggering event's `{ root, depth + 1 }`. Depth above 8: the event is dropped, the change kept.
 * - `nextAttemptAt` = `occurredAt` (the app clock): the database clock may run ahead of it.
 * - `afterInsert` (optional): the app's hook in the same transaction – e.g. enqueue automation runs for the rows.
 */
import { sql } from "drizzle-orm";
import { column, isTransaction, rowsOf, type AnyPgDatabase, type OutboxTableSpec } from "../db";
import { formatRef } from "../refs";
import type { EventCatalog } from "./catalog";
import { currentCausation, MAX_CAUSATION_DEPTH, type PlatformEventCausation } from "./causation";

export interface EmitOptions {
  /** See the module comment: undefined = ambient, null = none. */
  causation?: PlatformEventCausation | null;
  /** When the change happened (an audit entry's time); default now. */
  occurredAt?: Date;
}

export interface PendingEvent {
  type: string;
  subjectId: string;
  fields: Record<string, unknown>;
}

export interface InsertedEvent {
  id: string;
  tenantId: string;
  type: string;
  version: number;
  occurredAt: Date;
  subject: string;
  fields: Record<string, unknown>;
  causation: PlatformEventCausation | null;
}

export interface EventEmitterDeps<Tx extends AnyPgDatabase = AnyPgDatabase> {
  catalog: EventCatalog;
  outbox: OutboxTableSpec;
  /** The app's tenancy rule (read in the change's transaction). */
  isOperational(tx: Tx, tenantId: string): Promise<boolean>;
  afterInsert?(tx: Tx, events: InsertedEvent[]): Promise<void>;
  now?: () => Date;
  log?: (msg: string) => void;
}

const CHUNK = 500;

export function createEventEmitter<Tx extends AnyPgDatabase = AnyPgDatabase>(deps: EventEmitterDeps<Tx>) {
  const { catalog, outbox } = deps;
  const t = outbox.table;

  async function emitMany(tx: Tx, tenantId: string, events: readonly PendingEvent[], opts: EmitOptions = {}): Promise<string[]> {
    if (!isTransaction(tx)) throw new Error("emitPlatformEvents: must run inside the transaction of the change");
    if (events.length === 0) return [];
    // Validate everything before anything is written.
    const prepared = events.map((e) => {
      const def = catalog.get(e.type);
      if (!def) throw new Error(`emitPlatformEvents: ${e.type} is not in the event catalogue`);
      return { e, def, fields: def.fields.strict().parse(e.fields) as Record<string, unknown> };
    });
    const causation = opts.causation !== undefined ? opts.causation : currentCausation();
    if (causation && (!Number.isInteger(causation.depth) || causation.depth < 1)) {
      throw new Error("emitPlatformEvents: a caused event has an integer depth >= 1");
    }
    if (causation && causation.depth > MAX_CAUSATION_DEPTH) {
      (deps.log ?? console.warn)(`[platform-events] ${events.length} event(s) not emitted: causation depth ${causation.depth} > ${MAX_CAUSATION_DEPTH}`);
      return [];
    }
    if (!(await deps.isOperational(tx, tenantId))) return [];

    const occurredAt = opts.occurredAt ?? deps.now?.() ?? new Date();
    const stored = causation ? { root: causation.root, depth: causation.depth } : null;
    const inserted: InsertedEvent[] = [];
    for (let i = 0; i < prepared.length; i += CHUNK) {
      const rows = prepared.slice(i, i + CHUNK).map(({ e, def, fields }) => ({
        [outbox.tenantKey]: tenantId,
        type: e.type,
        version: def.version,
        occurredAt,
        nextAttemptAt: occurredAt,
        subject: formatRef(catalog.app, def.resource, e.subjectId),
        fields,
        causation: stored,
      }));
      const ids = (await tx
        .insert(t)
        .values(rows as never)
        .returning({ id: column(t, "id") })) as Array<{ id: string }>;
      ids.forEach((r, j) => {
        const row = rows[j]!;
        inserted.push({
          id: r.id,
          tenantId,
          type: row.type,
          version: row.version,
          occurredAt,
          subject: row.subject,
          fields: row.fields,
          causation: stored,
        });
      });
    }
    if (deps.afterInsert) await deps.afterInsert(tx, inserted);
    return inserted.map((r) => r.id);
  }

  /** Returns the event id, or null when nothing was emitted (non-operational tenant, chain too deep). */
  async function emit(tx: Tx, tenantId: string, type: string, subjectId: string, fields: Record<string, unknown>, opts: EmitOptions = {}) {
    const [id] = await emitMany(tx, tenantId, [{ type, subjectId, fields }], opts);
    return id ?? null;
  }

  return { emit, emitMany };
}

export type EventEmitter = ReturnType<typeof createEventEmitter>;

/** Helper for `isOperational`: the tenant's status column compared with the operational value(s). */
export async function tenantStatusIs(tx: AnyPgDatabase, table: OutboxTableSpec["table"], idKey: string, statusKey: string, tenantId: string, operational: readonly string[] = ["active"]) {
  const res = rowsOf<{ status: string }>(
    await tx.execute(sql`select ${column(table, statusKey)} as status from ${table} where ${column(table, idKey)} = ${tenantId} limit 1`),
  );
  return !!res[0] && operational.includes(res[0].status);
}
