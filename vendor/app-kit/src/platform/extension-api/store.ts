/**
 * Default storage of saved views and panels for apps that have none yet (SignWorks, FormWorks): drizzle table
 * factories, the same DDL as SQL for a hand-written migration, and `ViewStore` / `PanelStore` implementations with
 * the panel's rules (Bookworks' repositories): private views belong to their owner (the app's person key – the
 * portal `sub` is the natural choice), shared views are managed by `canManageShared`; at most `perList` views per
 * (list, group) and `perPlacement` panels per placement; positions are kept dense per group.
 */
import { and, asc, count, eq, gt, ilike, inArray, lt, max, or, sql, type SQL } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid, type PgColumn } from "drizzle-orm/pg-core";
import { column, type AnyPgDatabase, type KeyedTable } from "../db";
import { keysetConditions, keysetOrder, updatedAtText } from "../listing";
import { containsPattern } from "../resources";
import { ExtensionStoreError } from "./common";
import type { PanelStore, StoredPanel } from "./panels";
import type { StoredView, ViewActor, ViewStore, ViewVisibility } from "./views";

const tenantUuid = (ref: () => PgColumn) => uuid().notNull().references(ref, { onDelete: "cascade" });
function tenantColumn<K extends string>(key: K, ref: () => PgColumn) {
  return { [key]: tenantUuid(ref) } as { [P in K]: ReturnType<typeof tenantUuid> };
}
const tenantCol = (t: unknown, key: string) => (t as Record<string, PgColumn>)[key]!;

/** `saved_views`: one saved view of a panel list. */
export function savedViewsTable<K extends string>(tenantKey: K, tenantRef: () => PgColumn, name = "saved_views") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      ...tenantColumn(tenantKey, tenantRef),
      target: text().notNull(),
      name: text().notNull(),
      visibility: text().$type<ViewVisibility>().notNull().default("private"),
      /** The person a private view belongs to (the app's person key); null for shared views. */
      owner: text(),
      position: integer().notNull().default(0),
      definition: jsonb().notNull(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index(`${name}_list_idx`).on(tenantCol(t, tenantKey), t.target, t.visibility, t.position),
      check(`${name}_visibility_check`, sql`${t.visibility} in ('private', 'shared')`),
      check(`${name}_private_has_owner`, sql`(${t.visibility} = 'private') = (${t.owner} is not null)`),
    ],
  );
}

export function savedViewsSql(opts: { tenantTable: string; tenantColumn: string; table?: string }): string {
  const n = opts.table ?? "saved_views";
  const t = opts.tenantColumn;
  return `
create table if not exists ${n} (
  id uuid primary key default gen_random_uuid(),
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  target text not null,
  name text not null,
  visibility text not null default 'private' constraint ${n}_visibility_check check (visibility in ('private', 'shared')),
  owner text,
  position integer not null default 0,
  definition jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ${n}_private_has_owner check ((visibility = 'private') = (owner is not null))
);
create index if not exists ${n}_list_idx on ${n} (${t}, target, visibility, position);
`;
}

/** `panels`: one panel of the host app. */
export function panelsTable<K extends string>(tenantKey: K, tenantRef: () => PgColumn, name = "panels") {
  return pgTable(
    name,
    {
      id: uuid().primaryKey().defaultRandom(),
      ...tenantColumn(tenantKey, tenantRef),
      placement: text().notNull(),
      position: integer().notNull().default(0),
      definition: jsonb().notNull(),
      createdBy: text(),
      updatedBy: text(),
      createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index(`${name}_placement_idx`).on(tenantCol(t, tenantKey), t.placement, t.position)],
  );
}

export function panelsSql(opts: { tenantTable: string; tenantColumn: string; table?: string }): string {
  const n = opts.table ?? "panels";
  const t = opts.tenantColumn;
  return `
create table if not exists ${n} (
  id uuid primary key default gen_random_uuid(),
  ${t} uuid not null references ${opts.tenantTable}(id) on delete cascade,
  placement text not null,
  position integer not null default 0,
  definition jsonb not null,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ${n}_placement_idx on ${n} (${t}, placement, position);
`;
}

export interface ExtensionTableSpec {
  table: KeyedTable;
  tenantKey: string;
}

type Row = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

const toView = (r: Row): StoredView => ({
  id: r.id as string,
  target: r.target as string,
  name: r.name as string,
  visibility: r.visibility as ViewVisibility,
  owner: (r.owner as string | null) ?? null,
  position: r.position as number,
  definition: r.definition,
  createdAt: r.createdAt as Date,
  updatedAt: r.updatedAt as Date,
});

export function drizzleViewStore(spec: ExtensionTableSpec, opts: { perList?: number } = {}): ViewStore {
  const t = spec.table;
  const c = (k: string) => column(t, k);
  const perList = opts.perList ?? 50;
  const tenantIs = (tenantId: string) => eq(c(spec.tenantKey), tenantId);
  const visibleTo = (a: ViewActor): SQL => (a.owner ? or(eq(c("visibility"), "shared"), eq(c("owner"), a.owner))! : eq(c("visibility"), "shared"));
  const editable = (a: ViewActor, v: StoredView) => (v.visibility === "private" ? !!a.owner && v.owner === a.owner : a.canManageShared);
  const key = { updatedAt: c("updatedAt"), id: c("id") };

  async function visible(db: AnyPgDatabase, tenantId: string, a: ViewActor, id: string): Promise<StoredView> {
    const [r] = (await db.select().from(t).where(and(tenantIs(tenantId), visibleTo(a), eq(c("id"), id))).limit(1)) as Row[];
    if (!r) throw new ExtensionStoreError("not_found");
    return toView(r);
  }

  /** The group of a view: shared ones of the company, or one person's private ones. */
  const groupOf = (tenantId: string, target: string, visibility: ViewVisibility, owner: string | null) =>
    and(tenantIs(tenantId), eq(c("target"), target), eq(c("visibility"), visibility), ...(visibility === "private" ? [eq(c("owner"), owner!)] : []))!;

  async function endOf(db: AnyPgDatabase, group: SQL): Promise<{ count: number; next: number }> {
    const [r] = (await db.select({ n: count(), m: max(c("position")) }).from(t).where(group)) as Array<{ n: number; m: number | null }>;
    return { count: Number(r?.n ?? 0), next: r?.m === null || r?.m === undefined ? 0 : Number(r.m) + 1 };
  }

  return {
    async list(db, tenantId, a, q) {
      const conds: SQL[] = [tenantIs(tenantId), visibleTo(a)];
      if (q.target) conds.push(eq(c("target"), q.target));
      if (q.visibility) conds.push(eq(c("visibility"), q.visibility));
      if (q.ids) {
        if (q.ids.length === 0) return [];
        conds.push(inArray(c("id"), [...q.ids]));
      }
      if (q.search !== undefined) conds.push(ilike(c("name"), containsPattern(q.search)));
      conds.push(...keysetConditions(key, { after: q.after ?? null, updatedSince: q.updatedSince ?? null }));
      const rows = (await db
        .select({ r: t, u: updatedAtText(key) })
        .from(t)
        .where(and(...conds))
        .orderBy(...(q.search !== undefined ? [asc(c("name")), asc(c("id"))] : keysetOrder(key)))
        .limit(q.limit)) as Array<{ r: Row; u: string }>;
      return rows.map(({ r, u }) => ({ view: toView(r), u }));
    },

    async create(db, tenantId, a, input) {
      if (input.visibility === "private" && !a.owner) throw new ExtensionStoreError("forbidden");
      if (input.visibility === "shared" && !a.canManageShared) throw new ExtensionStoreError("forbidden");
      const owner = input.visibility === "private" ? a.owner : null;
      const end = await endOf(db, groupOf(tenantId, input.target, input.visibility, owner));
      if (end.count >= perList) throw new ExtensionStoreError("limit_reached");
      const [r] = (await db
        .insert(t)
        .values({ [spec.tenantKey]: tenantId, target: input.target, name: input.name, visibility: input.visibility, owner, position: end.next, definition: input.definition } as never)
        .returning()) as Row[];
      return toView(r!);
    },

    async update(db, tenantId, a, id, patch) {
      const v = await visible(db, tenantId, a, id);
      if (!editable(a, v)) throw new ExtensionStoreError("forbidden");
      const [r] = (await db
        .update(t)
        .set({ ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.definition ? { definition: patch.definition } : {}), updatedAt: new Date() } as never)
        .where(and(tenantIs(tenantId), eq(c("id"), id)))
        .returning()) as Row[];
      return toView(r!);
    },

    async setVisibility(db, tenantId, a, id, visibility) {
      const v = await visible(db, tenantId, a, id);
      if (v.visibility === visibility) return v;
      if (!a.canManageShared) throw new ExtensionStoreError("forbidden");
      // Sharing: only one's own private view; unsharing: the shared view becomes the ACTOR's private one.
      if (visibility === "shared" && v.owner !== a.owner) throw new ExtensionStoreError("forbidden");
      if (visibility === "private" && !a.owner) throw new ExtensionStoreError("forbidden");
      const owner = visibility === "private" ? a.owner : null;
      const end = await endOf(db, groupOf(tenantId, v.target, visibility, owner));
      if (end.count >= perList) throw new ExtensionStoreError("limit_reached");
      const [r] = (await db
        .update(t)
        .set({ visibility, owner, position: end.next, updatedAt: new Date() } as never)
        .where(and(tenantIs(tenantId), eq(c("id"), id)))
        .returning()) as Row[];
      return toView(r!);
    },

    async delete(db, tenantId, a, id) {
      const v = await visible(db, tenantId, a, id);
      if (!editable(a, v)) throw new ExtensionStoreError("forbidden");
      await db.delete(t).where(and(tenantIs(tenantId), eq(c("id"), id)));
    },
  };
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

const toPanel = (r: Row): StoredPanel => ({
  id: r.id as string,
  placement: r.placement as string,
  position: r.position as number,
  definition: r.definition,
  createdAt: r.createdAt as Date,
  updatedAt: r.updatedAt as Date,
});

export function drizzlePanelStore(spec: ExtensionTableSpec, opts: { perPlacement?: number } = {}): PanelStore {
  const t = spec.table;
  const c = (k: string) => column(t, k);
  const perPlacement = opts.perPlacement ?? 6;
  const tenantIs = (tenantId: string) => eq(c(spec.tenantKey), tenantId);
  const key = { updatedAt: c("updatedAt"), id: c("id") };

  async function get(db: AnyPgDatabase, tenantId: string, id: string): Promise<StoredPanel> {
    const [r] = (await db.select().from(t).where(and(tenantIs(tenantId), eq(c("id"), id))).limit(1)) as Row[];
    if (!r) throw new ExtensionStoreError("not_found");
    return toPanel(r);
  }

  async function endOf(db: AnyPgDatabase, tenantId: string, placement: string) {
    const [r] = (await db.select({ n: count(), m: max(c("position")) }).from(t).where(and(tenantIs(tenantId), eq(c("placement"), placement)))) as Array<{ n: number; m: number | null }>;
    return { count: Number(r?.n ?? 0), next: r?.m === null || r?.m === undefined ? 0 : Number(r.m) + 1 };
  }

  return {
    async list(db, tenantId, q) {
      const conds: SQL[] = [tenantIs(tenantId)];
      if (q.placement) conds.push(eq(c("placement"), q.placement));
      if (q.ids) {
        if (q.ids.length === 0) return [];
        conds.push(inArray(c("id"), [...q.ids]));
      }
      if (q.search !== undefined) conds.push(sql`${c("definition")}->>'title' ilike ${containsPattern(q.search)}`);
      conds.push(...keysetConditions(key, { after: q.after ?? null, updatedSince: q.updatedSince ?? null }));
      const rows = (await db
        .select({ r: t, u: updatedAtText(key) })
        .from(t)
        .where(and(...conds))
        .orderBy(...(q.search !== undefined ? [asc(c("placement")), asc(c("position")), asc(c("id"))] : keysetOrder(key)))
        .limit(q.limit)) as Array<{ r: Row; u: string }>;
      return rows.map(({ r, u }) => ({ panel: toPanel(r), u }));
    },

    async create(db, tenantId, actor, def) {
      const end = await endOf(db, tenantId, def.placement);
      if (end.count >= perPlacement) throw new ExtensionStoreError("limit_reached");
      const [r] = (await db
        .insert(t)
        .values({ [spec.tenantKey]: tenantId, placement: def.placement, position: end.next, definition: def, createdBy: actor.owner, updatedBy: actor.owner } as never)
        .returning()) as Row[];
      return toPanel(r!);
    },

    async update(db, tenantId, actor, id, def) {
      const p = await get(db, tenantId, id);
      let position = p.position;
      if (p.placement !== def.placement) {
        const end = await endOf(db, tenantId, def.placement);
        if (end.count >= perPlacement) throw new ExtensionStoreError("limit_reached");
        position = end.next;
      }
      const [r] = (await db
        .update(t)
        .set({ placement: def.placement, position, definition: def, updatedBy: actor.owner, updatedAt: new Date() } as never)
        .where(and(tenantIs(tenantId), eq(c("id"), id)))
        .returning()) as Row[];
      return toPanel(r!);
    },

    async move(db, tenantId, _actor, id, direction) {
      const p = await get(db, tenantId, id);
      const [n] = (await db
        .select()
        .from(t)
        .where(and(tenantIs(tenantId), eq(c("placement"), p.placement), direction === "up" ? lt(c("position"), p.position) : gt(c("position"), p.position)))
        .orderBy(direction === "up" ? sql`${c("position")} desc` : asc(c("position")))
        .limit(1)) as Row[];
      if (!n) return; // already first / last
      const now = new Date();
      await db.update(t).set({ position: n.position, updatedAt: now } as never).where(eq(c("id"), p.id));
      await db.update(t).set({ position: p.position, updatedAt: now } as never).where(eq(c("id"), n.id as string));
    },

    async delete(db, tenantId, _actor, id) {
      await get(db, tenantId, id);
      await db.delete(t).where(and(tenantIs(tenantId), eq(c("id"), id)));
    },
  };
}
