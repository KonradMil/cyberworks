/**
 * Panels through the platform API (contract §3.9, building tools) – the resource `{app}.panel` and the actions
 * `{app}.panel.create / update / move / delete`, generalised from Bookworks' hand-written ones.
 *
 * - Every principal with the extensions read scope reads panels (a panel holds no company data – the objects are
 *   read from the other app with the viewer's own token); writes need the panel rights of the area `panels`
 *   (`createExtensionRights`; app principals never write).
 * - The definition is panel format v1 (`@mikroapps/app-kit/panels`), checked against the host's placements and the
 *   company's catalogue (source app enabled, type readable by the host, scope type readable, create action callable,
 *   search for `link`) → 422 at `/definition/…`; without the catalogue (portal down) only the format and the
 *   placement are checked – the panel then degrades at render time like any panel whose app went away.
 * - Panels are configuration: no platform events.
 */
import { z } from "zod";
import { canSearch, findResource, isReadable, panelDefinitionSchema, panelProblems, readPanelDefinition, type CatalogAppLike, type PanelDefinition } from "../../panels";
import { closest } from "../../suggest";
import { defineAction, failures, objectId, type ActionDef } from "../actions/types";
import type { AnyPgDatabase } from "../db";
import type { ExtensionRights } from "../extensions";
import type { ErrorDetail } from "../http";
import type { FilterDef, ListQuery } from "../listing";
import type { BasePrincipal } from "../principal";
import { formatRef, typeOf } from "../refs";
import { objectEnvelope, objectEnvelopeSchema, type ResourceDef, type Summary } from "../resources";
import { ExtensionStoreError, type ExtensionActionCtx, type ExtensionCtx } from "./common";
import { mergePanelTexts, type PanelTexts, type PanelTextsOverride } from "./texts";

export interface StoredPanel {
  id: string;
  placement: string;
  position: number;
  /** Raw stored JSON (read with `readPanelDefinition`). */
  definition: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface PanelQuery {
  limit: number;
  after?: ListQuery["after"];
  updatedSince?: Date | null;
  placement?: string;
  ids?: readonly string[];
  /** Case-insensitive substring of `definition.title`, ordered by placement and position. */
  search?: string;
}

/** The person writing (`userId` = the app's person key, null for a company API key). */
export interface PanelActor {
  owner: string | null;
}

/** The app's storage of panels; throws `ExtensionStoreError` (`not_found`, `limit_reached`, `invalid`). */
export interface PanelStore {
  list(db: AnyPgDatabase, tenantId: string, q: PanelQuery): Promise<Array<{ panel: StoredPanel; u: string }>>;
  create(db: AnyPgDatabase, tenantId: string, actor: PanelActor, def: PanelDefinition): Promise<StoredPanel>;
  update(db: AnyPgDatabase, tenantId: string, actor: PanelActor, id: string, def: PanelDefinition): Promise<StoredPanel>;
  move(db: AnyPgDatabase, tenantId: string, actor: PanelActor, id: string, direction: "up" | "down"): Promise<void>;
  delete(db: AnyPgDatabase, tenantId: string, actor: PanelActor, id: string): Promise<void>;
}

export interface PanelApiOptions<P extends BasePrincipal, C, AC> {
  app: string;
  /** Area `panels`. */
  rights: ExtensionRights<P>;
  store: PanelStore;
  /** The host's placements (targets of its `panel` extension points) with their Polish titles. */
  placements: Readonly<Record<string, string>>;
  /** The settings page of panels in the panel (a panel's `url`). */
  settingsPath: string;
  /** Manifest `requires` (what the host may read in other apps). */
  requires: readonly string[];
  /** The company's catalogue (portal); `failed` = the portal did not answer. */
  catalog(x: { principal: P }): Promise<{ apps: readonly CatalogAppLike[]; failed: boolean }>;
  /** Most panels per placement (published in the error message). */
  perPlacement: number;
  ownerOf?(x: { db: AnyPgDatabase; principal: P }): Promise<string | null>;
  resourceCtx(c: C): ExtensionCtx<P>;
  actionCtx(a: AC): ExtensionActionCtx<P>;
  texts?: PanelTextsOverride;
}

export function createPanelApi<P extends BasePrincipal, C, AC>(o: PanelApiOptions<P, C, AC>) {
  const t: PanelTexts = mergePanelTexts(o.texts);
  const NAME = "panel";
  const type = typeOf(o.app, NAME);
  const placements = Object.keys(o.placements) as [string, ...string[]];
  if (placements.length === 0) throw new Error("createPanelApi: no placements");
  const placementEnum = z.enum(placements);

  const schema = z.object({
    ...objectEnvelopeSchema(o.app, NAME),
    placement: placementEnum,
    position: z.int(),
    title: z.string().nullable(),
    definition: panelDefinitionSchema.nullable(),
  });

  const filters: FilterDef[] = [{ name: "placement", description: t.filterPlacement(placements.join(", ")), schema: placementEnum }];

  function toObject(c: ExtensionCtx<P>, p: StoredPanel): Record<string, unknown> {
    const read = readPanelDefinition(p.definition);
    return {
      ...objectEnvelope(o.app, c.appUrl, NAME, o.settingsPath, p),
      placement: p.placement,
      position: p.position,
      title: read.ok ? read.definition.title : null,
      definition: read.ok ? read.definition : null,
    };
  }

  function toSummary(c: ExtensionCtx<P>, p: StoredPanel): Summary {
    const read = readPanelDefinition(p.definition);
    return {
      ref: formatRef(o.app, NAME, p.id),
      type,
      title: read.ok ? read.definition.title : t.resourceTitle,
      subtitle: [o.placements[p.placement] ?? p.placement, read.ok ? read.definition.source.type : null].filter(Boolean).join(" · "),
      status: null,
      url: `${c.appUrl}${o.settingsPath}`,
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  const resource: ResourceDef<C> = {
    name: NAME,
    collection: "panels",
    title: t.resourceTitle,
    readScope: o.rights.scopes.read,
    personalData: false,
    filters,
    schema,
    async list(ctx, q) {
      const c = o.resourceCtx(ctx);
      if (!o.rights.canRead(c.principal, "panels")) return [];
      const rows = await o.store.list(c.db, c.principal.tenantId, { limit: q.limit, after: q.after, updatedSince: q.updatedSince, ...(q.filters.placement ? { placement: q.filters.placement } : {}) });
      return rows.map(({ panel, u }) => ({ data: toObject(c, panel), key: { u, i: panel.id } }));
    },
    async get(ctx, id) {
      const c = o.resourceCtx(ctx);
      if (!o.rights.canRead(c.principal, "panels")) return null;
      const [row] = await o.store.list(c.db, c.principal.tenantId, { limit: 1, ids: [id] });
      return row ? toObject(c, row.panel) : null;
    },
    async summaries(ctx, ids) {
      const c = o.resourceCtx(ctx);
      if (!o.rights.canRead(c.principal, "panels")) return new Map();
      const rows = await o.store.list(c.db, c.principal.tenantId, { limit: ids.length, ids });
      return new Map(rows.map(({ panel }) => [panel.id, toSummary(c, panel)]));
    },
    async search(ctx, q, limit) {
      const c = o.resourceCtx(ctx);
      if (!o.rights.canRead(c.principal, "panels")) return [];
      const rows = await o.store.list(c.db, c.principal.tenantId, { limit, search: q.trim() });
      return rows.map(({ panel }) => toSummary(c, panel));
    },
  };

  // --- actions -------------------------------------------------------------------------------------------------

  const panelId = () => objectId(type, t.props.panelId);
  const definitionInput = () => panelDefinitionSchema.meta(t.props.definition);

  async function checkDefinition(c: ExtensionActionCtx<P>, def: PanelDefinition): Promise<void> {
    const out: ErrorDetail[] = [];
    if (!Object.hasOwn(o.placements, def.placement)) out.push({ path: "/definition/placement", message: t.issues.placement(placements.join(", ")), allowed: closest(def.placement, placements) });
    if (def.source.app === o.app) out.push({ path: "/definition/source/app", message: t.issues.ownApp });
    const { apps, failed } = await o.catalog({ principal: c.principal });
    if (!failed && out.length === 0) {
      for (const x of panelProblems(def, apps, o.requires)) {
        if (x.code === "app_disabled") out.push({ path: "/definition/source/app", message: t.issues.appDisabled(x.app) });
        if (x.code === "source_unreadable") {
          const readable = apps.filter((a) => a.app !== o.app).flatMap((a) => a.resources.filter((r) => isReadable(r, o.requires)).map((r) => r.type));
          const allowed = closest(x.type, readable, 10);
          out.push({
            path: "/definition/source/type",
            message: allowed.length > 0 ? `${t.issues.sourceUnreadable(x.type)} ${t.issues.allowed(allowed.join(", "))}` : t.issues.sourceUnreadable(x.type),
            ...(allowed.length > 0 ? { allowed } : {}),
          });
        }
        if (x.code === "scope_unreadable") out.push({ path: "/definition/source/scope/ref", message: t.issues.scopeUnreadable(x.type) });
        if (x.code === "create_unavailable") out.push({ path: "/definition/actions/create/action", message: t.issues.createUnavailable(x.action) });
      }
      const found = findResource(apps, def.source.type);
      if (def.actions.link && found && !canSearch(found.resource)) out.push({ path: "/definition/actions/link", message: t.issues.linkUnsupported(def.source.type) });
    }
    if (out.length > 0) throw failures.validation(out);
  }

  async function call<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (err) {
      if (!ExtensionStoreError.is(err)) throw err;
      switch (err.code) {
        case "not_found":
          throw failures.notFound();
        case "forbidden":
          throw failures.forbidden("this principal may not manage panels", t.errors.forbidden);
        case "limit_reached":
          throw failures.conflict(`at most ${o.perPlacement} panels per placement`, t.errors.limit(o.perPlacement));
        case "invalid":
          throw failures.validation(err.details.map((d) => ({ path: d.path ?? "/definition", message: d.message })));
      }
    }
  }

  async function writer(c: ExtensionActionCtx<P>): Promise<PanelActor> {
    o.rights.requireWrite(c.principal, "panels");
    return { owner: c.principal.subjectType === "user" && o.ownerOf ? await o.ownerOf({ db: c.db, principal: c.principal }) : null };
  }

  const base = { resource: NAME, scope: o.rights.scopes.write, configuration: true } as const;

  const create = defineAction<AC, z.ZodObject>({
    ...base,
    verb: "create",
    effect: "write",
    ...t.actions.create,
    input: z.strictObject({ definition: definitionInput() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const a = await writer(c);
      const def = (input as { definition: PanelDefinition }).definition;
      await checkDefinition(c, def);
      return (await call(() => o.store.create(c.db, c.principal.tenantId, a, def))).id;
    },
  });

  const update = defineAction<AC, z.ZodObject>({
    ...base,
    verb: "update",
    effect: "write",
    ...t.actions.update,
    input: z.strictObject({ panelId: panelId(), definition: definitionInput() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const a = await writer(c);
      const i = input as { panelId: string; definition: PanelDefinition };
      await checkDefinition(c, i.definition);
      await call(() => o.store.update(c.db, c.principal.tenantId, a, i.panelId, i.definition));
      return i.panelId;
    },
  });

  const move = defineAction<AC, z.ZodObject>({
    ...base,
    verb: "move",
    // Undone by the opposite move.
    effect: "write",
    ...t.actions.move,
    input: z.strictObject({ panelId: panelId(), direction: z.enum(["up", "down"]).meta(t.props.direction) }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const a = await writer(c);
      const i = input as { panelId: string; direction: "up" | "down" };
      await call(() => o.store.move(c.db, c.principal.tenantId, a, i.panelId, i.direction));
      return i.panelId;
    },
  });

  const remove = defineAction<AC, z.ZodObject>({
    ...base,
    verb: "delete",
    // A deleted panel cannot be brought back by another action (a new one gets a new id).
    effect: "irreversible",
    returnsObject: false,
    ...t.actions.delete,
    input: z.strictObject({ panelId: panelId() }),
    async run(ac, input) {
      const c = o.actionCtx(ac);
      const a = await writer(c);
      await call(() => o.store.delete(c.db, c.principal.tenantId, a, (input as { panelId: string }).panelId));
      return null;
    },
  });

  const actions: ActionDef<AC>[] = [create, update, move, remove];
  return { resource, actions, create, update, move, delete: remove, texts: t };
}
