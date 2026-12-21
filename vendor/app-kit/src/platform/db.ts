/**
 * Database access of the kit: drizzle helpers that take the APP's table objects and column keys as parameters
 * (the five apps name things differently – `tenants.id` vs `workspaces.id`, `tenant_id` vs `workspace_id`,
 * `platform_action_idempotency.sub` vs `platform_idempotency.subject`…). Nothing here imports an app schema.
 *
 * Works with any drizzle Postgres driver (postgres-js, node-postgres); `execute` results are normalised by `rowsOf`.
 * A new app can define its tables with `platformOutboxTable` / `platformIdempotencyTable` (recommended layout).
 */
import { is, sql, type SQL } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  PgTransaction,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgColumn,
  type PgDatabase,
  type PgTable,
} from "drizzle-orm/pg-core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any driver / schema
export type AnyPgDatabase = PgDatabase<any, any, any>;

/** A drizzle table; its columns are addressed by their TypeScript keys (strings) in the specs below. */
export type KeyedTable = PgTable;

/** Rows of `db.execute(…)` for postgres-js (array) and node-postgres (`{ rows }`). */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

/** Is this handle a transaction (or savepoint)? Compares drizzle entity kinds – safe across module graphs. */
export const isTransaction = (db: unknown): boolean => is(db, PgTransaction);

/**
 * Takes a transaction-scoped advisory lock without waiting; false = someone else holds it. The key is any string
 * (hashed with `hashtextextended`); build it with `lockKey(...)` so parts cannot run into each other.
 */
export async function tryAdvisoryXactLock(tx: AnyPgDatabase, key: string): Promise<boolean> {
  const res = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as ok`);
  return rowsOf<{ ok: boolean }>(res)[0]?.ok === true;
}

/** Unambiguous lock key: `name:` + JSON array of the parts (a ":" inside a client id cannot collide). */
export const lockKey = (name: string, ...parts: readonly string[]) => `${name}:${JSON.stringify(parts)}`;

export function column(table: KeyedTable, key: string): PgColumn {
  const c = (table as unknown as Record<string, unknown>)[key];
  if (!c || typeof c !== "object") throw new Error(`table has no column "${key}"`);
  return c as PgColumn;
}

/**
 * The app's tenant table as the kit needs it: its id, the portal organization id, and the app's OWN definition of
 * "operational" (from its tenancy module – the kit never decides tenant status by itself).
 */
export interface TenantTableSpec {
  table: KeyedTable;
  /** TS key of the primary key column (`id`). */
  idKey: string;
  /** TS key of the organization id column (`organizationId`). */
  organizationIdKey: string;
  /** SQL condition "this tenant is operational" over `table` (e.g. `eq(tenants.status, "active")`). */
  operational: () => SQL;
}

/**
 * The outbox table. Columns other than the tenant column use the TS keys every app already has:
 * id, seq, type, version, occurredAt, subject, fields, causation, state, attempts, nextAttemptAt, lastError,
 * rejectReason, settledAt.
 */
export interface OutboxTableSpec {
  table: KeyedTable;
  /** TS key of the tenant column: `tenantId` (Bookworks, TableWorks, FormWorks) or `workspaceId` (KanbanWorks, SignWorks). */
  tenantKey: string;
}

/** The action idempotency table: TS keys of its columns (they differ between the apps). */
export interface IdempotencyTableSpec {
  table: KeyedTable;
  columns: {
    tenant: string;
    clientId: string;
    /** `sub` (Bookworks) or `subject` (the others). */
    subject: string;
    action: string;
    key: string;
    requestHash: string;
    /** `responseStatus` or `statusCode` (FormWorks). */
    status: string;
    /** `responseBody` or `body` (FormWorks). */
    body: string;
    createdAt: string;
    /** Present in TableWorks, SignWorks, FormWorks; without it expiry is computed from `createdAt`. */
    expiresAt?: string;
  };
}

// ---------------------------------------------------------------------------
// Recommended table layout for new apps (and the kit's own tests)
// ---------------------------------------------------------------------------

export interface PlatformEventCausation {
  root: string;
  depth: number;
}

/**
 * `platform_outbox` with a tenant column named `tenantKey` referencing `tenantId` (pass the tenant table's id column).
 * `state` is text with values pending | sent | rejected (an app may keep its pgEnum – the kit only compares values).
 */
export function platformOutboxTable(tenantKey: string, tenantRef: () => PgColumn, name = "platform_outbox") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      seq: bigint({ mode: "number" }).generatedAlwaysAsIdentity().notNull(),
      [tenantKey]: uuid()
        .notNull()
        .references(tenantRef, { onDelete: "cascade" }),
      type: text().notNull(),
      version: integer().notNull(),
      occurredAt: timestamp({ withTimezone: true }).notNull(),
      subject: text().notNull(),
      fields: jsonb().$type<Record<string, unknown>>().notNull(),
      causation: jsonb().$type<PlatformEventCausation>(),
      state: text().$type<"pending" | "sent" | "rejected">().notNull().default("pending"),
      attempts: integer().notNull().default(0),
      nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      lastError: text(),
      rejectReason: text(),
      settledAt: timestamp({ withTimezone: true }),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index(`${name}_pending_idx`)
        .on(t[tenantKey] as PgColumn, t.occurredAt, t.seq)
        .where(sql`${t.state} = 'pending'`),
      index(`${name}_settled_idx`).on(t.state, t.settledAt).where(sql`${t.state} <> 'pending'`),
    ],
  );
}

/** `platform_idempotency` (TableWorks / SignWorks layout: `subject`, `response_status`, `response_body`, `expires_at`). */
export function platformIdempotencyTable(tenantKey: string, tenantRef: () => PgColumn, name = "platform_idempotency") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      [tenantKey]: uuid()
        .notNull()
        .references(tenantRef, { onDelete: "cascade" }),
      clientId: text().notNull(),
      subject: text().notNull(),
      action: text().notNull(),
      key: text().notNull(),
      requestHash: text().notNull(),
      responseStatus: integer().notNull(),
      responseBody: jsonb().notNull(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      expiresAt: timestamp({ withTimezone: true }).notNull(),
    },
    (t) => [
      uniqueIndex(`${name}_key_uq`).on(t[tenantKey] as PgColumn, t.clientId, t.subject, t.action, t.key),
      index(`${name}_expires_idx`).on(t.expiresAt),
    ],
  );
}

/** The spec of a table made by `platformIdempotencyTable`. */
export const recommendedIdempotencyColumns = (tenantKey: string): IdempotencyTableSpec["columns"] => ({
  tenant: tenantKey,
  clientId: "clientId",
  subject: "subject",
  action: "action",
  key: "key",
  requestHash: "requestHash",
  status: "responseStatus",
  body: "responseBody",
  createdAt: "createdAt",
  expiresAt: "expiresAt",
});

/** DDL of the recommended tables (for a hand-written migration; the column names match the drizzle definitions). */
export function platformTablesSql(opts: { tenantTable: string; tenantColumn: string; outbox?: string; idempotency?: string }): string {
  const o = opts.outbox ?? "platform_outbox";
  const i = opts.idempotency ?? "platform_idempotency";
  const t = opts.tenantColumn;
  return `
create table if not exists ${o} (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity not null,
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  type text not null,
  version integer not null,
  occurred_at timestamptz not null,
  subject text not null,
  fields jsonb not null,
  causation jsonb,
  state text not null default 'pending' check (state in ('pending','sent','rejected')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  reject_reason text,
  settled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists ${o}_pending_idx on ${o} (${t}, occurred_at, seq) where state = 'pending';
create index if not exists ${o}_settled_idx on ${o} (state, settled_at) where state <> 'pending';
create table if not exists ${i} (
  id uuid primary key default gen_random_uuid(),
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  client_id text not null,
  subject text not null,
  action text not null,
  key text not null,
  request_hash text not null,
  response_status integer not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create unique index if not exists ${i}_key_uq on ${i} (${t}, client_id, subject, action, key);
create index if not exists ${i}_expires_idx on ${i} (expires_at);
`;
}
