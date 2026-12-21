/**
 * Storage of automation rules and runs: the APP's two tables, addressed by TS column keys (like platform/db.ts).
 *
 * All three apps that run the engine (Bookworks, SignWorks, FormWorks) already use the same TS keys for every column
 * except the tenant column (`tenantId` / `workspaceId`) and three optional extras – so their EXISTING tables are
 * mapped as they are, no data migration:
 *
 * - rules: id, <tenant>, name, enabled, triggerEvents (text[]), definition (jsonb), revision, consecutiveFailures,
 *   disabledReason, lastRunAt, lastRunState, createdBy, updatedBy, createdAt, updatedAt;
 *   optional `triggerKind` + `nextFireAt` (schedule and button triggers – Bookworks), optional parent key
 *   (`formId` – FormWorks: a rule bound to one parent object);
 * - runs: id, <tenant>, ruleId, ruleRevision, state, reason, error, event (jsonb), causation (jsonb), steps (jsonb),
 *   snapshot (jsonb), attempts, retryGeneration, retryFromStep, nextAttemptAt, lockedUntil, startedAt, finishedAt,
 *   durationMs, createdAt; optional `triggerKey` (exactly-once key of schedule / button runs – Bookworks), optional
 *   `redactedAt` (FormWorks: rendered inputs stripped).
 *
 * Optional columns are detected from the table object: a host without `nextFireAt` simply does not run schedules.
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uuid, type PgColumn } from "drizzle-orm/pg-core";
import type { KeyedTable, PlatformEventCausation } from "../db";

export interface RuleTableSpec {
  table: KeyedTable;
  /** `tenantId` (Bookworks, FormWorks) or `workspaceId` (SignWorks). */
  tenantKey: string;
  /** FormWorks: `formId` – every rule belongs to one parent object; omit when rules are company-wide. */
  parentKey?: string;
}

export interface RunTableSpec {
  table: KeyedTable;
  tenantKey: string;
}

export const hasColumn = (table: KeyedTable, key: string): boolean => !!(table as unknown as Record<string, unknown>)[key];

export interface RunEvent {
  id: string;
  type: string;
  occurredAt: string;
  subject: string;
  fields: Record<string, unknown>;
}

/** A rule row as the kit reads it (TS keys of the specs above). */
export interface RuleRow {
  id: string;
  tenantId: string;
  parentId: string | null;
  name: string;
  enabled: boolean;
  triggerEvents: string[];
  triggerKind: string | null;
  nextFireAt: Date | null;
  definition: Record<string, unknown>;
  revision: number;
  consecutiveFailures: number;
  disabledReason: string | null;
  lastRunAt: Date | null;
  lastRunState: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RunState = "pending" | "running" | "succeeded" | "failed" | "skipped";

export interface RunRow {
  id: string;
  tenantId: string;
  ruleId: string;
  ruleRevision: number;
  state: RunState;
  reason: string | null;
  error: string | null;
  event: RunEvent;
  causation: PlatformEventCausation;
  steps: unknown[];
  snapshot: Record<string, unknown> | null;
  attempts: number;
  retryGeneration: number;
  retryFromStep: number | null;
  triggerKey: string | null;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  createdAt: Date;
}

/** Normalises a selected row of the app's table into `RuleRow`. */
export function toRuleRow(spec: RuleTableSpec, raw: Record<string, unknown>): RuleRow {
  return {
    ...(raw as unknown as RuleRow),
    tenantId: raw[spec.tenantKey] as string,
    parentId: spec.parentKey ? ((raw[spec.parentKey] as string | null) ?? null) : null,
    triggerKind: (raw.triggerKind as string | undefined) ?? "event",
    nextFireAt: (raw.nextFireAt as Date | null | undefined) ?? null,
  };
}

export function toRunRow(spec: RunTableSpec, raw: Record<string, unknown>): RunRow {
  return { ...(raw as unknown as RunRow), tenantId: raw[spec.tenantKey] as string, triggerKey: (raw.triggerKey as string | null | undefined) ?? null };
}

// ---------------------------------------------------------------------------
// Recommended tables for new apps (Bookworks' layout, the most complete one)
// ---------------------------------------------------------------------------

/**
 * `automation_rules` with every optional column. `parent`: a rule bound to one object of the app (FormWorks' form) –
 * its column key and a reference to the parent's id.
 */
export function automationRulesTable(tenantKey: string, tenantRef: () => PgColumn, opts: { name?: string; parent?: { key: string; ref?: () => PgColumn } } = {}) {
  const name = opts.name ?? "automation_rules";
  const parent = opts.parent;
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      [tenantKey]: uuid()
        .notNull()
        .references(tenantRef, { onDelete: "cascade" }),
      ...(parent ? { [parent.key]: parent.ref ? uuid().notNull().references(parent.ref, { onDelete: "cascade" }) : uuid().notNull() } : {}),
      name: text().notNull(),
      enabled: boolean().notNull().default(true),
      triggerEvents: text().array().notNull().default(sql`'{}'::text[]`),
      triggerKind: text().notNull().default("event"),
      nextFireAt: timestamp({ withTimezone: true }),
      definition: jsonb().$type<Record<string, unknown>>().notNull(),
      revision: integer().notNull().default(1),
      consecutiveFailures: integer().notNull().default(0),
      disabledReason: text(),
      lastRunAt: timestamp({ withTimezone: true }),
      lastRunState: text(),
      createdBy: uuid(),
      updatedBy: uuid(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      unique(`${name}_tenant_id_uq`).on((t as unknown as Record<string, PgColumn>)[tenantKey]!, t.id),
      index(`${name}_trigger_events_idx`).using("gin", t.triggerEvents).where(sql`${t.enabled}`),
      index(`${name}_next_fire_idx`).on(t.nextFireAt).where(sql`${t.enabled} and ${t.nextFireAt} is not null`),
    ],
  );
}

export function automationRunsTable(tenantKey: string, tenantRef: () => PgColumn, opts: { name?: string; rules?: () => PgColumn } = {}) {
  const name = opts.name ?? "automation_runs";
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      [tenantKey]: uuid()
        .notNull()
        .references(tenantRef, { onDelete: "cascade" }),
      ruleId: opts.rules ? uuid().notNull().references(opts.rules, { onDelete: "cascade" }) : uuid().notNull(),
      ruleRevision: integer().notNull(),
      state: text().notNull().default("pending"),
      reason: text(),
      error: text(),
      event: jsonb().$type<RunEvent>().notNull(),
      causation: jsonb().$type<PlatformEventCausation>().notNull(),
      steps: jsonb().$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
      snapshot: jsonb().$type<Record<string, unknown> | null>(),
      redactedAt: timestamp({ withTimezone: true }),
      attempts: integer().notNull().default(0),
      retryGeneration: integer().notNull().default(0),
      retryFromStep: integer(),
      triggerKey: text(),
      nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      lockedUntil: timestamp({ withTimezone: true }),
      startedAt: timestamp({ withTimezone: true }),
      finishedAt: timestamp({ withTimezone: true }),
      durationMs: integer(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      unique(`${name}_rule_trigger_key_uq`).on(t.ruleId, t.triggerKey),
      index(`${name}_due_idx`).on(t.nextAttemptAt).where(sql`${t.state} in ('pending', 'running')`),
      index(`${name}_tenant_created_idx`).on((t as unknown as Record<string, PgColumn>)[tenantKey]!, t.createdAt),
    ],
  );
}

/**
 * DDL of the recommended tables (snake_case columns, as drizzle `casing: "snake_case"` maps the factories above).
 * `parentColumn`: FormWorks-style rules bound to one object (no FK – add one to your parent table in the migration).
 */
export function automationTablesSql(opts: { tenantTable: string; tenantColumn: string; parentColumn?: string; rules?: string; runs?: string }): string {
  const r = opts.rules ?? "automation_rules";
  const n = opts.runs ?? "automation_runs";
  const t = opts.tenantColumn;
  return `
create table if not exists ${r} (
  id uuid primary key default gen_random_uuid(),
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  ${opts.parentColumn ? `${opts.parentColumn} uuid not null,` : ""}
  name text not null check (length(name) between 1 and 120),
  enabled boolean not null default true,
  trigger_events text[] not null default '{}'::text[],
  trigger_kind text not null default 'event',
  next_fire_at timestamptz,
  definition jsonb not null,
  revision integer not null default 1,
  consecutive_failures integer not null default 0,
  disabled_reason text,
  last_run_at timestamptz,
  last_run_state text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (${t}, id)
);
create index if not exists ${r}_trigger_events_idx on ${r} using gin (trigger_events) where enabled;
create index if not exists ${r}_next_fire_idx on ${r} (next_fire_at) where enabled and next_fire_at is not null;
create table if not exists ${n} (
  id uuid primary key default gen_random_uuid(),
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  rule_id uuid not null,
  rule_revision integer not null,
  state text not null default 'pending',
  reason text,
  error text,
  event jsonb not null,
  causation jsonb not null,
  steps jsonb not null default '[]'::jsonb,
  snapshot jsonb,
  redacted_at timestamptz,
  attempts integer not null default 0,
  retry_generation integer not null default 0,
  retry_from_step integer,
  trigger_key text,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer,
  created_at timestamptz not null default now(),
  foreign key (${t}, rule_id) references ${r} (${t}, id) on delete cascade,
  unique (rule_id, trigger_key)
);
create index if not exists ${n}_due_idx on ${n} (next_attempt_at) where state in ('pending', 'running');
create index if not exists ${n}_tenant_created_idx on ${n} (${t}, created_at);
`;
}

/**
 * Migration that adds schedule and button triggers to an event-only table pair (SignWorks, FormWorks today).
 */
export function automationScheduleColumnsSql(opts: { rules?: string; runs?: string } = {}): string {
  const r = opts.rules ?? "automation_rules";
  const n = opts.runs ?? "automation_runs";
  return `
alter table ${r} add column if not exists trigger_kind text not null default 'event';
alter table ${r} add column if not exists next_fire_at timestamptz;
create index if not exists ${r}_next_fire_idx on ${r} (next_fire_at) where enabled and next_fire_at is not null;
alter table ${n} add column if not exists trigger_key text;
create unique index if not exists ${n}_rule_trigger_key_uq on ${n} (rule_id, trigger_key);
`;
}
