/**
 * Removing the links of permanently deleted objects (contract §5a.2: "apps call it when the object is permanently
 * deleted") through a queue table drained by a job – so a portal that is down for a while never leaves links behind,
 * and no deletion path can forget it.
 *
 *   // in the deleting transaction (or by the statement-level trigger of `linkCleanupTriggerSql`):
 *   await enqueueLinkCleanup(tx, spec, tenantId, [{ ref, movedTo: survivorRef }]);
 *   // worker, every minute:
 *   const job = createLinkCleanupJob({ db, queue: spec, tenants, portal: () => portalClientOrNull });
 *   await job.processDue();
 *
 * Rules (KanbanWorks' queue + Bookworks' moves + FormWorks' "never list first"):
 * - Claimed in batches with FOR UPDATE SKIP LOCKED and a lease (`next_attempt_at` pushed forward), so several workers
 *   never send the same row twice at once; the portal calls happen after the claim's commit.
 * - Without `movedTo` the job calls `DELETE /links?ref=` directly – it does NOT list first: `GET /links` hides links to
 *   an app currently disabled for the company, a listing would leave exactly those behind. With `movedTo` (a merge)
 *   the visible links are re-created on the survivor (author kept), then everything of the deleted object is removed.
 * - Any failure (transport, 5xx, 429, 401, 403 organization_unavailable…): exponential backoff up to 6 h; given up
 *   (row deleted, logged) after `maxAgeMs` (30 days) – the other side then shows an "unavailable" badge, which the
 *   contract allows. Retries are safe: `DELETE /links?ref=` answers 204 also when nothing is left.
 * - Rows of a tenant that is not operational wait (they are deleted with the tenant by its purge – the portal purges a
 *   deleted company's links itself).
 * - Without a portal client (not configured) nothing is sent; the rows wait.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uuid, type PgColumn } from "drizzle-orm/pg-core";
import { column, type AnyPgDatabase, type KeyedTable, type TenantTableSpec } from "../db";
import { PortalError } from "../portal/errors";
import type { PortalClient } from "../portal/client";
import { formatRef } from "../refs";
import { dropLinksOf } from "./service";

export const LINK_CLEANUP_CRON = "* * * * *";
export const LINK_CLEANUP_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const BATCH = 100;
const CONCURRENCY = 4;
const LEASE_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 6 * 60 * 60_000;

/**
 * The app's cleanup queue. Either a `ref` column (the recommended table: any object type, merges) or – KanbanWorks'
 * existing `platform_link_cleanup.card_id` – an id column plus the app key and resource name to build the ref from.
 * Other columns use the TS keys `id`, `attempts`, `nextAttemptAt`, `lastError`, `createdAt`.
 */
export interface LinkCleanupSpec {
  table: KeyedTable;
  /** `tenantId` or `workspaceId`. */
  tenantKey: string;
  ref: { key: string } | { idKey: string; app: string; resource: string };
  /** TS key of an optional "moved to" ref column (merges). */
  movedToKey?: string;
}

export function cleanupBackoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

/** Recommended queue table: `platform_link_cleanup (id, {tenant}, ref, moved_to, attempts, next_attempt_at, last_error, created_at)`. */
export function platformLinkCleanupTable(tenantKey: string, tenantRef: () => PgColumn, name = "platform_link_cleanup") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      [tenantKey]: uuid()
        .notNull()
        .references(tenantRef, { onDelete: "cascade" }),
      ref: text().notNull(),
      movedTo: text(),
      attempts: integer().notNull().default(0),
      nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      lastError: text(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index(`${name}_due_idx`).on(t.nextAttemptAt)],
  );
}

/** The spec of a table made by `platformLinkCleanupTable`. */
export const recommendedLinkCleanupSpec = (table: KeyedTable, tenantKey: string): LinkCleanupSpec => ({ table, tenantKey, ref: { key: "ref" }, movedToKey: "movedTo" });

/** DDL of the recommended queue table (column names match the drizzle definition with snake_case casing). */
export function linkCleanupTableSql(opts: { tenantTable: string; tenantColumn: string; table?: string }): string {
  const t = opts.table ?? "platform_link_cleanup";
  return `
create table if not exists ${t} (
  id uuid primary key default gen_random_uuid(),
  ${opts.tenantColumn} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  ref text not null,
  moved_to text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now()
);
create index if not exists ${t}_due_idx on ${t} (next_attempt_at);
`;
}

/**
 * A statement-level `AFTER DELETE` trigger that queues every deleted row of `objectTable` – whatever deleted it (one
 * object, a parent, cascades). KanbanWorks' migration 0013 pattern, generalised to the `ref` column.
 */
export function linkCleanupTriggerSql(opts: {
  objectTable: string;
  /** Column of the object's id and of its tenant in `objectTable`. */
  idColumn?: string;
  tenantColumn: string;
  app: string;
  resource: string;
  queueTable?: string;
  /** Tenant column of the queue (default = `tenantColumn`). */
  queueTenantColumn?: string;
}): string {
  const q = opts.queueTable ?? "platform_link_cleanup";
  const fn = `${opts.objectTable}_platform_link_cleanup_enqueue`;
  const prefix = `mikroapps://${opts.app}/${opts.resource}/`;
  return `
create or replace function ${fn}() returns trigger language plpgsql as $$
begin
  insert into ${q} (${opts.queueTenantColumn ?? opts.tenantColumn}, ref)
    select ${opts.tenantColumn}, '${prefix}' || ${opts.idColumn ?? "id"}::text from deleted_rows;
  return null;
end $$;
drop trigger if exists ${opts.objectTable}_platform_link_cleanup on ${opts.objectTable};
create trigger ${opts.objectTable}_platform_link_cleanup after delete on ${opts.objectTable}
  referencing old table as deleted_rows for each statement execute function ${fn}();
`;
}

/** Queues objects whose links must go – call it in the transaction that deletes them. */
export async function enqueueLinkCleanup(
  tx: AnyPgDatabase,
  spec: LinkCleanupSpec,
  tenantId: string,
  items: ReadonlyArray<string | { ref: string; movedTo?: string | null }>,
): Promise<void> {
  if (items.length === 0) return;
  if (!("key" in spec.ref)) throw new Error("enqueueLinkCleanup: a queue keyed by object id is filled by its own trigger");
  const refKey = spec.ref.key;
  const rows = items.map((i) => {
    const it = typeof i === "string" ? { ref: i } : i;
    return {
      [spec.tenantKey]: tenantId,
      [refKey]: it.ref,
      ...(spec.movedToKey && it.movedTo ? { [spec.movedToKey]: it.movedTo } : {}),
    };
  });
  for (let i = 0; i < rows.length; i += 500) await tx.insert(spec.table).values(rows.slice(i, i + 500) as never);
}

export interface LinkCleanupJobDeps {
  db: AnyPgDatabase;
  queue: LinkCleanupSpec;
  tenants: TenantTableSpec;
  /** The portal client, or null when not configured (rows wait). A function so it can be created lazily. */
  portal: PortalClient | null | (() => PortalClient | null);
  now?: () => Date;
  batch?: number;
  concurrency?: number;
  leaseMs?: number;
  maxAgeMs?: number;
  log?: (msg: string) => void;
}

export interface LinkCleanupPass {
  removed: number;
  moved: number;
  failed: number;
  expired: number;
}

interface Claimed {
  id: string;
  ref: string;
  movedTo: string | null;
  attempts: number;
  createdAt: Date;
  organizationId: string;
}

export function createLinkCleanupJob(deps: LinkCleanupJobDeps) {
  const q = deps.queue;
  const t = q.table;
  const c = (k: string) => column(t, k);
  const tc = (k: string) => column(deps.tenants.table, k);
  const log = deps.log ?? ((m: string) => console.error(m));
  const refExpr =
    "key" in q.ref ? sql<string>`${c(q.ref.key)}` : sql<string>`${`mikroapps://${q.ref.app}/${q.ref.resource}/`} || ${c(q.ref.idKey)}::text`;

  /** One pass over up to `batch` due rows. */
  async function processDue(): Promise<LinkCleanupPass> {
    const result: LinkCleanupPass = { removed: 0, moved: 0, failed: 0, expired: 0 };
    const portal = typeof deps.portal === "function" ? deps.portal() : deps.portal;
    if (!portal) return result;
    const now = deps.now?.() ?? new Date();

    const claimed = await deps.db.transaction(async (tx) => {
      const rows = (await tx
        .select({
          id: sql<string>`${c("id")}`,
          ref: refExpr,
          movedTo: q.movedToKey ? sql<string | null>`${c(q.movedToKey)}` : sql<null>`null`,
          attempts: sql<number>`${c("attempts")}`,
          createdAt: sql<Date>`${c("createdAt")}`,
          organizationId: sql<string>`${tc(deps.tenants.organizationIdKey)}`,
        })
        .from(t)
        .innerJoin(deps.tenants.table, eq(tc(deps.tenants.idKey), c(q.tenantKey)))
        .where(and(sql`${c("nextAttemptAt")} <= ${now.toISOString()}::timestamptz`, deps.tenants.operational()))
        .orderBy(asc(c("nextAttemptAt")), asc(c("id")))
        .limit(deps.batch ?? BATCH)
        .for("update", { of: t, skipLocked: true })) as unknown as Array<Omit<Claimed, "createdAt" | "attempts"> & { createdAt: Date | string; attempts: number | string }>;
      if (rows.length > 0) {
        await tx
          .update(t)
          .set({ nextAttemptAt: new Date(now.getTime() + (deps.leaseMs ?? LEASE_MS)) } as never)
          .where(inArray(c("id"), rows.map((r) => r.id)));
      }
      return rows.map((r): Claimed => ({ ...r, attempts: Number(r.attempts), createdAt: new Date(r.createdAt) }));
    });

    let next = 0;
    const work = async () => {
      for (let i = next++; i < claimed.length; i = next++) {
        const row = claimed[i]!;
        try {
          const { moved } = await dropLinksOf(portal, row.organizationId, row.ref, row.movedTo);
          await deps.db.delete(t).where(eq(c("id"), row.id));
          result.removed++;
          result.moved += moved;
        } catch (e) {
          const attempts = row.attempts + 1;
          const error = PortalError.is(e) ? `${e.code}${e.status ? `:${e.status}` : ""}${e.error ? `:${e.error}` : ""}` : e instanceof Error ? e.name : "error";
          if (now.getTime() - row.createdAt.getTime() > (deps.maxAgeMs ?? LINK_CLEANUP_MAX_AGE_MS)) {
            log(`[platform-links] giving up the link clean-up of a deleted object after ${attempts} attempts (${error})`);
            await deps.db.delete(t).where(eq(c("id"), row.id));
            result.expired++;
          } else {
            await deps.db
              .update(t)
              .set({ attempts, lastError: error.slice(0, 200), nextAttemptAt: new Date(now.getTime() + cleanupBackoffMs(attempts)) } as never)
              .where(eq(c("id"), row.id));
            result.failed++;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(deps.concurrency ?? CONCURRENCY, claimed.length) }, work));
    return result;
  }

  return { processDue };
}

/** A ref of this app's object (for `enqueueLinkCleanup` call sites). */
export const cleanupRef = (app: string, resource: string, id: string) => formatRef(app, resource, id);
