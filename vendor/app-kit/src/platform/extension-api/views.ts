/**
 * Saved views of an app's panel lists through the platform API (contract §3.9, building tools) – the resource
 * `{app}.view` and the actions `{app}.view.create / update / set_shared / delete / options`, generalised from
 * Bookworks' hand-written ones.
 *
 * Rules (the panel's view bar):
 * - a PRIVATE view is seen and changed only by its owner (a person); a SHARED view is seen by everyone with the
 *   extensions read scope and managed by the roles the app allows for the area `views.shared`;
 * - `service` (company API key) acts as the owner WITHOUT a person: shared views only; `app` principals read only;
 * - the definition is view format v1 (`@mikroapps/app-kit/views`), checked against the list as THIS principal sees
 *   it (custom fields, ref values, filters hidden for the role) → 422 at `/definition/…` with Polish messages and
 *   `allowed` (closest names first);
 * - views are configuration: no platform events.
 *
 * Storage is the app's (`ViewStore`) – Bookworks wraps its repository; an app without one uses `drizzleViewStore`
 * over `savedViewsTable` (store.ts).
 */
import { z } from "zod";
import { closest } from "../../suggest";
import { CUSTOM_FIELD_PREFIX, listIssues, readDefinition, VIEW_LIMITS, VIEW_PARAM, viewDefinitionSchema, type ListContext, type ListIssue, type ListSpec, type ViewDefinition } from "../../views";
import { defineAction, failures, objectId, type ActionDef } from "../actions/types";
import type { AnyPgDatabase } from "../db";
import type { ExtensionRights } from "../extensions";
import type { ErrorDetail } from "../http";
import type { FilterDef, ListQuery } from "../listing";
import type { BasePrincipal } from "../principal";
import { formatRef, typeOf } from "../refs";
import { objectEnvelope, objectEnvelopeSchema, type ResourceDef, type Summary } from "../resources";
import { ExtensionStoreError, type ExtensionCtx, type ExtensionActionCtx } from "./common";
import { mergeViewTexts, withAppKey, type ViewTexts, type ViewTextsOverride } from "./texts";

export type ViewVisibility = "private" | "shared";

export interface StoredView {
  id: string;
  /** The list: a resource type of this app (`bookworks.booking`). */
  target: string;
  name: string;
  visibility: ViewVisibility;
  /** The person a private view belongs to (the app's person key – a local user id or the portal `sub`); null when shared. */
  owner: string | null;
  position: number;
  /** Raw stored JSON (read with `readDefinition`). */
  definition: unknown;
  createdAt: Date;
  updatedAt: Date;
}

/** Who reads / writes: the person key (null = company level, no person) and the right to manage shared views. */
export interface ViewActor {
  owner: string | null;
  canManageShared: boolean;
}

export interface ViewQuery {
  limit: number;
  after?: ListQuery["after"];
  updatedSince?: Date | null;
  target?: string;
  visibility?: ViewVisibility;
  ids?: readonly string[];
  /** Case-insensitive substring of the name (search), ordered by name. */
  search?: string;
}

/**
 * The app's storage of saved views. Every method sees only what `actor` may see (shared + own private) and throws
 * `ExtensionStoreError` (`not_found`, `forbidden`, `limit_reached`, `invalid`).
 */
export interface ViewStore {
  /** Rows in (updatedAt, id) order with the cursor text of `updated_at` (`u`), or by name when `search` is set. */
  list(db: AnyPgDatabase, tenantId: string, actor: ViewActor, q: ViewQuery): Promise<Array<{ view: StoredView; u: string }>>;
  create(db: AnyPgDatabase, tenantId: string, actor: ViewActor, input: { target: string; name: string; visibility: ViewVisibility; definition: ViewDefinition }): Promise<StoredView>;
  update(db: AnyPgDatabase, tenantId: string, actor: ViewActor, id: string, patch: { name?: string; definition?: ViewDefinition }): Promise<StoredView>;
  setVisibility(db: AnyPgDatabase, tenantId: string, actor: ViewActor, id: string, visibility: ViewVisibility): Promise<StoredView>;
  delete(db: AnyPgDatabase, tenantId: string, actor: ViewActor, id: string): Promise<void>;
}

export interface ViewListDef {
  spec: ListSpec;
  /** Polish title of the list ("Rezerwacje"). */
  title: string;
  /** The list's page in the panel (`/panel/rezerwacje`); a view's `url` is `{appUrl}{path}?view={id}`. */
  path: string;
}

export interface ViewOptionsCustomField {
  /** `cf.<key>` */
  name: string;
  label: string;
  fieldType: string;
  /** Polish description of accepted filter values. */
  filterValues: string;
  options?: Array<{ value: string; label: string }>;
}

export interface ViewApiOptions<P extends BasePrincipal, C, AC> {
  app: string;
  /** From `createExtensionRights`: areas `views` (read / write own) and `views.shared` (manage shared views). */
  rights: ExtensionRights<P>;
  store: ViewStore;
  /** The app's lists that take views, keyed by target type. */
  lists: Readonly<Record<string, ViewListDef>>;
  /** The list context of the principal (custom fields, valid ref ids, filters hidden for the role, today). */
  listContext(x: { db: AnyPgDatabase; principal: P; target: string; role: string; now: Date }): Promise<ListContext>;
  /** The principal's person key (Bookworks: the local user id; null for company-level principals or before sign-in). */
  ownerOf(x: { db: AnyPgDatabase; principal: P }): Promise<string | null>;
  /** Values of `ref` filters for `{app}.view.options` (`{ service: [{ value, label }] }`). */
  refValues?(x: { db: AnyPgDatabase; principal: P; target: string }): Promise<Record<string, Array<{ value: string; label: string }>>>;
  /** Custom fields usable in the list for `{app}.view.options`. */
  customFields?(x: { db: AnyPgDatabase; principal: P; target: string }): Promise<ViewOptionsCustomField[]>;
  resourceCtx(c: C): ExtensionCtx<P>;
  actionCtx(a: AC): ExtensionActionCtx<P>;
  texts?: ViewTextsOverride;
}

export function createViewApi<P extends BasePrincipal, C, AC>(o: ViewApiOptions<P, C, AC>) {
  const t: ViewTexts = withAppKey(mergeViewTexts(o.texts), o.app);
  const NAME = "view";
  const type = typeOf(o.app, NAME);
  const targets = Object.keys(o.lists) as [string, ...string[]];
  if (targets.length === 0) throw new Error("createViewApi: no lists");
  const targetEnum = z.enum(targets);
  const listTitle = (target: string) => o.lists[target]?.title ?? target;
  const pathOf = (target: string, id: string) => `${o.lists[target]?.path ?? ""}?${VIEW_PARAM}=${id}`;

  async function actorOf(db: AnyPgDatabase, p: P): Promise<ViewActor> {
    return { owner: p.subjectType === "user" ? await o.ownerOf({ db, principal: p }) : null, canManageShared: o.rights.canWrite(p, "views.shared") };
  }

  const canEdit = (p: P, a: ViewActor, v: StoredView) =>
    p.subjectType !== "app" && (v.visibility === "private" ? !!a.owner && v.owner === a.owner : a.canManageShared);

  const schema = z.object({
    ...objectEnvelopeSchema(o.app, NAME),
    target: targetEnum,
    name: z.string(),
    visibility: z.enum(["private", "shared"]),
    position: z.int(),
    definition: viewDefinitionSchema.nullable(),
    canEdit: z.boolean(),
  });

  const filters: FilterDef[] = [
    { name: "target", description: t.filterTarget(targets.join(", ")), schema: targetEnum },
    { name: "visibility", description: t.filterVisibility, schema: z.enum(["private", "shared"]) },
  ];

  function toObject(c: ExtensionCtx<P>, a: ViewActor, v: StoredView): Record<string, unknown> {
    const read = readDefinition(v.definition);
    return {
      ...objectEnvelope(o.app, c.appUrl, NAME, pathOf(v.target, v.id), v),
      target: v.target,
      name: v.name,
      visibility: v.visibility,
      position: v.position,
      definition: read.ok ? read.definition : null,
      canEdit: canEdit(c.principal, a, v),
    };
  }

  const toSummary = (c: ExtensionCtx<P>, v: StoredView): Summary => ({
    ref: formatRef(o.app, NAME, v.id),
    type,
    title: v.name,
    subtitle: listTitle(v.target),
    status: v.visibility === "shared" ? t.shared : t.private,
    url: `${c.appUrl}${pathOf(v.target, v.id)}`,
    updatedAt: v.updatedAt.toISOString(),
  });

  /** Readers: who may read views at all (a person by the panel's rule; company level always). */
  async function reader(c: ExtensionCtx<P>): Promise<ViewActor | null> {
    if (!o.rights.canRead(c.principal, "views")) return null;
    return actorOf(c.db, c.principal);
  }

  const resource: ResourceDef<C> = {
    name: NAME,
    collection: "views",
    title: t.resourceTitle,
    readScope: o.rights.scopes.read,
    personalData: false,
    filters,
    schema,
    async list(ctx, q) {
      const c = o.resourceCtx(ctx);
      const a = await reader(c);
      if (!a) return [];
      const rows = await o.store.list(c.db, c.principal.tenantId, a, {
        limit: q.limit,
        after: q.after,
        updatedSince: q.updatedSince,
        ...(q.filters.target ? { target: q.filters.target } : {}),
        ...(q.filters.visibility ? { visibility: q.filters.visibility as ViewVisibility } : {}),
      });
      return rows.map(({ view, u }) => ({ data: toObject(c, a, view), key: { u, i: view.id } }));
    },
    async get(ctx, id) {
      const c = o.resourceCtx(ctx);
      const a = await reader(c);
      if (!a) return null;
      const [row] = await o.store.list(c.db, c.principal.tenantId, a, { limit: 1, ids: [id] });
      return row ? toObject(c, a, row.view) : null;
    },
    async summaries(ctx, ids) {
      const c = o.resourceCtx(ctx);
      const a = await reader(c);
      if (!a) return new Map();
      const rows = await o.store.list(c.db, c.principal.tenantId, a, { limit: ids.length, ids });
      return new Map(rows.map(({ view }) => [view.id, toSummary(c, view)]));
    },
    async search(ctx, q, limit) {
      const c = o.resourceCtx(ctx);
      const a = await reader(c);
      if (!a) return [];
      const rows = await o.store.list(c.db, c.principal.tenantId, a, { limit, search: q.trim() });
      return rows.map(({ view }) => toSummary(c, view));
    },
  };

  // --- actions -------------------------------------------------------------------------------------------------

  const viewId = () => objectId(type, t.props.viewId);
  const viewName = () => z.string().trim().min(1).max(VIEW_LIMITS.nameLength).meta(t.props.viewName);
  const definitionInput = () => viewDefinitionSchema.meta(t.props.definition);

  /** A list issue → detail with a Polish message and, for an unknown name or value, the valid ones (`allowed`). */
  function issueDetail(i: ListIssue, spec: ListSpec, ctx: ListContext): ErrorDetail {
    const path = `/definition${i.path}`;
    const hidden = new Set(ctx.hiddenFilters ?? []);
    const cf = ctx.customFields.map((c) => `${CUSTOM_FIELD_PREFIX}${c.key}`);
    const with_ = (message: string, allowed: string[]): ErrorDetail => (allowed.length > 0 ? { path, message: `${message} ${t.issues.allowed(allowed.join(", "))}`, allowed } : { path, message });
    switch (i.code) {
      case "filter_unavailable":
        return { path, message: t.issues.filterUnavailable(i.field) };
      case "invalid_filter": {
        const names = [...spec.filters.filter((f) => !hidden.has(f.name)).map((f) => f.name), ...cf];
        if (!names.includes(i.field)) return with_(t.issues.unknownFilter(i.field), closest(i.field, names));
        const fs = spec.filters.find((f) => f.name === i.field);
        if (fs?.kind === "enum") return with_(t.issues.invalidFilterValue(i.field), [...fs.values]);
        return { path, message: t.issues.invalidFilterValue(i.field) };
      }
      case "too_many_custom_field_filters":
        return { path, message: t.issues.tooManyCustomFieldFilters(i.max) };
      case "unknown_column":
        return with_(t.issues.unknownColumn(i.column), closest(i.column, [...spec.columns.map((c) => c.id), ...cf]));
      case "too_many_custom_field_columns":
        return { path, message: t.issues.tooManyCustomFieldColumns(i.max) };
      case "invalid_sort":
        return with_(t.issues.invalidSort(i.field), spec.sorts.map((x) => x.field));
    }
  }

  async function checkDefinition(c: ExtensionActionCtx<P>, target: string, def: ViewDefinition): Promise<void> {
    const list = o.lists[target];
    if (!list) throw failures.validation([{ path: "/target", message: t.issues.unknownTarget, allowed: targets }]);
    const ctx = await o.listContext({ db: c.db, principal: c.principal, target, role: o.rights.effectiveRole(c.principal), now: c.now });
    const found = listIssues(list.spec, ctx, def);
    if (found.length > 0) throw failures.validation(found.map((i) => issueDetail(i, list.spec, ctx)));
  }

  /** Store errors → contract errors. */
  async function call<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (err) {
      if (!ExtensionStoreError.is(err)) throw err;
      switch (err.code) {
        case "not_found":
          throw failures.notFound();
        case "forbidden":
          throw failures.forbidden("this principal may not change this view", t.errors.forbidden);
        case "limit_reached":
          throw failures.conflict("too many views in this list and group", t.errors.limit);
        case "invalid":
          throw failures.validation(err.details.map((d) => ({ path: d.path ?? "/definition", message: d.message })));
      }
    }
  }

  async function writer(c: ExtensionActionCtx<P>): Promise<ViewActor> {
    o.rights.requireWrite(c.principal, "views");
    return actorOf(c.db, c.principal);
  }

  /** A private view needs a person with a person key. */
  function requirePerson(c: ExtensionActionCtx<P>, a: ViewActor, path: string): void {
    if (a.owner !== null) return;
    if (c.principal.subjectType === "user") throw failures.conflict("the person has no local account yet", t.errors.privateNeedsSignIn);
    throw failures.validation([{ path, message: t.issues.personalViewForKey }]);
  }

  const create = defineAction<AC, z.ZodObject>({
    resource: NAME,
    verb: "create",
    scope: o.rights.scopes.write,
    effect: "write",
    configuration: true,
    ...t.actions.create,
    input: z.strictObject({ target: targetEnum.meta(t.props.target), name: viewName(), shared: z.boolean().meta(t.props.shared), definition: definitionInput() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const i = input as { target: string; name: string; shared: boolean; definition: ViewDefinition };
      const a = await writer(c);
      if (!i.shared) requirePerson(c, a, "/shared");
      if (i.shared && !a.canManageShared) throw failures.forbidden("this role may not create shared views", t.errors.forbidden);
      await checkDefinition(c, i.target, i.definition);
      return (await call(() => o.store.create(c.db, c.principal.tenantId, a, { target: i.target, name: i.name, visibility: i.shared ? "shared" : "private", definition: i.definition }))).id;
    },
  });

  const update = defineAction<AC, z.ZodObject>({
    resource: NAME,
    verb: "update",
    scope: o.rights.scopes.write,
    effect: "write",
    configuration: true,
    ...t.actions.update,
    input: z.strictObject({ viewId: viewId(), name: viewName().optional(), definition: definitionInput().optional() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const i = input as { viewId: string; name?: string; definition?: ViewDefinition };
      const a = await writer(c);
      if (i.definition) {
        const [row] = await o.store.list(c.db, c.principal.tenantId, a, { limit: 1, ids: [i.viewId] });
        if (!row) throw failures.notFound();
        await checkDefinition(c, row.view.target, i.definition);
      }
      await call(() => o.store.update(c.db, c.principal.tenantId, a, i.viewId, { ...(i.name !== undefined ? { name: i.name } : {}), ...(i.definition ? { definition: i.definition } : {}) }));
      return i.viewId;
    },
  });

  const setShared = defineAction<AC, z.ZodObject>({
    resource: NAME,
    verb: "set_shared",
    scope: o.rights.scopes.write,
    // Undone by the opposite call.
    effect: "write",
    configuration: true,
    ...t.actions.setShared,
    input: z.strictObject({ viewId: viewId(), shared: z.boolean().meta(t.props.shared) }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const i = input as { viewId: string; shared: boolean };
      const a = await writer(c);
      if (!i.shared) requirePerson(c, a, "/shared");
      if (!a.canManageShared) throw failures.forbidden("this role may not share or unshare views", t.errors.forbidden);
      await call(() => o.store.setVisibility(c.db, c.principal.tenantId, a, i.viewId, i.shared ? "shared" : "private"));
      return i.viewId;
    },
  });

  const remove = defineAction<AC, z.ZodObject>({
    resource: NAME,
    verb: "delete",
    scope: o.rights.scopes.write,
    // A deleted view cannot be brought back by another action.
    effect: "irreversible",
    configuration: true,
    returnsObject: false,
    ...t.actions.delete,
    input: z.strictObject({ viewId: viewId() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const i = input as { viewId: string };
      const a = await writer(c);
      await call(() => o.store.delete(c.db, c.principal.tenantId, a, i.viewId));
      return null;
    },
  });

  const value = z.object({ value: z.string(), label: z.string() });
  const optionsOutput = z.object({
    lists: z.array(
      z.object({
        target: z.string(),
        title: z.string(),
        filters: z.array(z.object({ name: z.string(), kind: z.enum(["text", "enum", "ref", "date"]), description: z.string(), values: z.array(value).optional() })),
        columns: z.array(z.object({ id: z.string(), fixed: z.boolean() })),
        sorts: z.array(z.object({ field: z.string(), defaultDirection: z.enum(["asc", "desc"]) })),
        defaultSort: z.object({ field: z.string(), direction: z.enum(["asc", "desc"]) }),
        customFields: z.array(z.object({ name: z.string(), label: z.string(), fieldType: z.string(), filterValues: z.string(), options: z.array(value).optional() })),
        limits: z.object({ filters: z.int(), columns: z.int(), customFieldFilters: z.int(), customFieldColumns: z.int(), nameLength: z.int() }),
      }),
    ),
  });

  const options = defineAction<AC, z.ZodObject>({
    resource: NAME,
    verb: "options",
    scope: o.rights.scopes.read,
    effect: "read",
    ...t.actions.options,
    output: optionsOutput,
    input: z.strictObject({ target: targetEnum.optional().meta(t.props.optionsTarget) }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      o.rights.requireRead(c.principal, "views");
      const i = input as { target?: string };
      const role = o.rights.effectiveRole(c.principal);
      const lists = [];
      for (const target of i.target ? [i.target] : targets) {
        const { spec, title } = o.lists[target]!;
        const ctx = await o.listContext({ db: c.db, principal: c.principal, target, role, now: c.now });
        const hidden = new Set(ctx.hiddenFilters ?? []);
        const refs = (await o.refValues?.({ db: c.db, principal: c.principal, target })) ?? {};
        lists.push({
          target,
          title,
          filters: spec.filters
            .filter((f) => !hidden.has(f.name))
            .map((f) => {
              switch (f.kind) {
                case "enum":
                  return { name: f.name, kind: f.kind, description: t.options.enum, values: f.values.map((v) => ({ value: v, label: v })) };
                case "ref":
                  return { name: f.name, kind: f.kind, description: t.options.ref, values: refs[f.name] ?? [] };
                case "date":
                  return { name: f.name, kind: f.kind, description: t.options.date };
                case "text":
                  return { name: f.name, kind: f.kind, description: t.options.text };
              }
            }),
          columns: spec.columns.map((x) => ({ id: x.id, fixed: x.fixed === true })),
          sorts: spec.sorts.map((x) => ({ field: x.field, defaultDirection: x.defaultDirection })),
          defaultSort: spec.defaultSort,
          customFields: (await o.customFields?.({ db: c.db, principal: c.principal, target })) ?? [],
          limits: {
            filters: VIEW_LIMITS.filters,
            columns: VIEW_LIMITS.columns,
            customFieldFilters: spec.maxCustomFieldFilters,
            customFieldColumns: spec.maxCustomFieldColumns,
            nameLength: VIEW_LIMITS.nameLength,
          },
        });
      }
      return { data: { lists } };
    },
  });

  const actions: ActionDef<AC>[] = [create, update, setShared, remove, options];
  return { resource, actions, create, update, setShared, delete: remove, options, texts: t };
}
