/**
 * The panel DEFINITION – a public, versioned JSON format (documented in index.ts).
 *
 * Two readers, as for saved views (src/lib/views/definition.ts):
 * - `panelDefinitionSchema` (strict) for WRITES: an editor, the API or an AI assistant sending a definition gets a
 *   precise error instead of a silently trimmed panel;
 * - `readPanelDefinition` (lenient) for STORED definitions: whatever still parses is kept, item by item, so a panel
 *   written by a newer editor or damaged by hand never breaks the page it is shown on.
 *
 * Pure: zod only, no app imports.
 */
import { z } from "zod";

/** Current version of the format. A change that old readers cannot ignore = a new version + a migration below. */
export const PANEL_DEFINITION_VERSION = 1;

/** Kinds this version knows. Planned (not built): `details`, `form`, `chart` – each a new member of the union. */
export const PANEL_KINDS = ["linked_list"] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

export const PANEL_LIMITS = {
  titleLength: 60,
  columns: 8,
  labelLength: 60,
  pathDepth: 4,
  pathSegmentLength: 64,
  limitMin: 1,
  limitMax: 50,
  limitDefault: 10,
} as const;

/** App key (contract §1: the portal key / OIDC client id). */
export const APP_KEY_RE = /^[a-z][a-z0-9_-]*$/;
/** Resource type `{app}.{name}` (contract §1). */
export const RESOURCE_TYPE_RE = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_]*$/;
/** Object ref `mikroapps://{app}/{name}/{id}` (contract §1). */
export const PANEL_REF_RE = /^mikroapps:\/\/([a-z][a-z0-9_-]*)\/([a-z][a-z0-9_]*)\/([A-Za-z0-9_-]{1,128})$/;
/** One segment of a column path: a property name or a key of a map (TableWorks field ids, custom field keys). */
export const PATH_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A property of the source object that holds a reference `{ ref, id, … }` (contract §3.1). */
export const PROPERTY_RE = /^[a-z][a-zA-Z0-9_]{0,63}$/;
/** Action name `{app}.{resource name}.{verb}` (contract §4). */
export const ACTION_NAME_RE = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export const COLUMN_FORMATS = ["auto", "text", "number", "percent", "date", "datetime", "boolean"] as const;
export type ColumnFormat = (typeof COLUMN_FORMATS)[number];

export function parsePanelRef(ref: string): { app: string; name: string; id: string } | null {
  const m = PANEL_REF_RE.exec(ref);
  return m ? { app: m[1]!, name: m[2]!, id: m[3]! } : null;
}

export const typeOfRef = (ref: string): string | null => {
  const p = parsePanelRef(ref);
  return p ? `${p.app}.${p.name}` : null;
};

export function isPath(path: string): boolean {
  const parts = path.split(".");
  return parts.length >= 1 && parts.length <= PANEL_LIMITS.pathDepth && parts.every((p) => PATH_SEGMENT_RE.test(p));
}

/** A new instance per use: published schemas annotate each place separately. */
const pathSchema = () => z.string().max(PANEL_LIMITS.pathDepth * (PANEL_LIMITS.pathSegmentLength + 1)).refine(isPath, {
  message: `a path of 1–${PANEL_LIMITS.pathDepth} segments of [A-Za-z0-9_-] joined by "."`,
});

const label = z.string().trim().min(1).max(PANEL_LIMITS.labelLength);
const limitSchema = z.int().min(PANEL_LIMITS.limitMin).max(PANEL_LIMITS.limitMax);

export const panelScopeSchema = z.strictObject({
  /** The source object's property holding a reference to the container (`table` of a TableWorks record). */
  property: z.string().regex(PROPERTY_RE),
  /** Only objects whose `{property}.ref` equals this ref are shown (and offered by the picker). */
  ref: z.string().regex(PANEL_REF_RE),
  /** Display only (settings, notes): the container's name when the panel was saved. Never used for matching. */
  label: label.optional(),
});

export const panelSourceSchema = z
  .strictObject({
    /** The app that owns the objects. */
    app: z.string().regex(APP_KEY_RE),
    /** Its resource type, `{app}.{name}`. */
    type: z.string().regex(RESOURCE_TYPE_RE),
    scope: panelScopeSchema.nullable().default(null),
  })
  .superRefine((s, ctx) => {
    if (!s.type.startsWith(`${s.app}.`)) ctx.addIssue({ code: "custom", path: ["type"], message: "the type must belong to the source app" });
    if (s.scope && parsePanelRef(s.scope.ref)?.app !== s.app) ctx.addIssue({ code: "custom", path: ["scope", "ref"], message: "the scope must be an object of the source app" });
  });

export const panelColumnSchema = z.strictObject({
  /** Dot path into the other app's object (`title`, `values.fld_x`, `customFields.vin`, `board.name`). */
  path: pathSchema(),
  label,
  /** How the value is shown; `auto` guesses from the value (ISO dates, numbers, booleans). */
  format: z.enum(COLUMN_FORMATS).default("auto"),
});

export const panelSortSchema = z.strictObject({
  path: pathSchema(),
  direction: z.enum(["asc", "desc"]),
});

export const panelActionsSchema = z.strictObject({
  /** People who may edit the host object can link existing objects (picker restricted to the source). */
  link: z.boolean().default(true),
  /** A create action of the source app (`tableworks.record.create`): "add new" creates the object and links it. */
  create: z.strictObject({ action: z.string().regex(ACTION_NAME_RE) }).nullable().default(null),
});

const common = {
  version: z.literal(PANEL_DEFINITION_VERSION),
  /** The `target` of a `panel` extension point the HOST app declares in its manifest (`bookworks.customer`). */
  placement: z.string().regex(RESOURCE_TYPE_RE),
  title: z.string().trim().min(1).max(PANEL_LIMITS.titleLength),
};

export const linkedListSchema = z
  .strictObject({
    ...common,
    kind: z.literal("linked_list"),
    source: panelSourceSchema,
    columns: z
      .array(panelColumnSchema)
      .max(PANEL_LIMITS.columns)
      .default([])
      .refine((cs) => new Set(cs.map((c) => c.path)).size === cs.length, { message: "duplicate column path" }),
    /** null = the order the objects were linked (oldest first). */
    sort: panelSortSchema.nullable().default(null),
    /** Rows shown before "show all". */
    limit: limitSchema.default(PANEL_LIMITS.limitDefault),
    actions: panelActionsSchema.default({ link: true, create: null }),
  })
  .superRefine((d, ctx) => {
    const action = d.actions.create?.action;
    if (action && !action.startsWith(`${d.source.app}.`)) ctx.addIssue({ code: "custom", path: ["actions", "create", "action"], message: "the action must belong to the source app" });
  });

/** Every kind; new kinds join this union (consumers ignore kinds they do not know – see `readPanelDefinition`). */
export const panelDefinitionSchema = z.discriminatedUnion("kind", [linkedListSchema]);

export type PanelScope = z.infer<typeof panelScopeSchema>;
export type PanelSource = z.infer<typeof panelSourceSchema>;
export type PanelColumn = z.infer<typeof panelColumnSchema>;
export type PanelSort = z.infer<typeof panelSortSchema>;
export type PanelActions = z.infer<typeof panelActionsSchema>;
export type LinkedListDefinition = z.infer<typeof linkedListSchema>;
export type PanelDefinition = z.infer<typeof panelDefinitionSchema>;
/** What a writer may send: defaults filled in by the schema. */
export type PanelDefinitionInput = z.input<typeof panelDefinitionSchema>;

export type ReadPanelResult =
  | { ok: true; definition: PanelDefinition; /** Items that did not parse and were left out. */ skipped: number }
  /** Written by a newer app (version or kind this code does not know), or not a definition at all: not shown. */
  | { ok: false; reason: "unsupported_version" | "unsupported_kind" | "not_a_definition" };

/**
 * Migrations from older versions, keyed by the version they upgrade FROM. None yet: version 1 is the first.
 * Each returns a raw object of the next version (validated afterwards like any stored definition).
 */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Lenient reader of a stored definition. Never throws. The core (placement, title, kind, source) must parse – without
 * it there is nothing to show; columns that do not parse are skipped, a broken sort / limit / actions falls back to
 * its default.
 */
export function readPanelDefinition(raw: unknown): ReadPanelResult {
  if (!isRecord(raw)) return { ok: false, reason: "not_a_definition" };
  let obj = raw;
  const versionOf = (o: Record<string, unknown>) => (typeof o.version === "number" && Number.isInteger(o.version) && o.version >= 1 ? o.version : null);
  let version = versionOf(obj);
  if (version === null) return { ok: false, reason: "not_a_definition" };
  while (version < PANEL_DEFINITION_VERSION) {
    const migrate = MIGRATIONS[version];
    if (!migrate) return { ok: false, reason: "not_a_definition" };
    obj = migrate(obj);
    const next: number | null = versionOf(obj);
    if (next === null || next <= version) return { ok: false, reason: "not_a_definition" };
    version = next;
  }
  if (version !== PANEL_DEFINITION_VERSION) return { ok: false, reason: "unsupported_version" };
  if (typeof obj.kind !== "string") return { ok: false, reason: "not_a_definition" };
  if (!(PANEL_KINDS as readonly string[]).includes(obj.kind)) return { ok: false, reason: "unsupported_kind" };

  const placement = common.placement.safeParse(obj.placement);
  const title = common.title.safeParse(obj.title);
  const source = panelSourceSchema.safeParse(obj.source);
  if (!placement.success || !title.success || !source.success) return { ok: false, reason: "not_a_definition" };

  let skipped = 0;
  const columns: PanelColumn[] = [];
  if (Array.isArray(obj.columns)) {
    for (const item of obj.columns) {
      const c = panelColumnSchema.safeParse(item);
      if (c.success && !columns.some((x) => x.path === c.data.path) && columns.length < PANEL_LIMITS.columns) columns.push(c.data);
      else skipped++;
    }
  } else if (obj.columns !== undefined) skipped++;

  let sort: PanelSort | null = null;
  if (obj.sort !== undefined && obj.sort !== null) {
    const s = panelSortSchema.safeParse(obj.sort);
    if (s.success) sort = s.data;
    else skipped++;
  }

  let limit: number = PANEL_LIMITS.limitDefault;
  if (obj.limit !== undefined) {
    const l = limitSchema.safeParse(obj.limit);
    if (l.success) limit = l.data;
    else skipped++;
  }

  let actions: PanelActions = { link: true, create: null };
  if (obj.actions !== undefined) {
    const a = panelActionsSchema.safeParse(obj.actions);
    if (a.success && (!a.data.create || a.data.create.action.startsWith(`${source.data.app}.`))) actions = a.data;
    else skipped++;
  }

  return {
    ok: true,
    definition: {
      version: PANEL_DEFINITION_VERSION,
      placement: placement.data,
      title: title.data,
      kind: "linked_list",
      source: source.data,
      columns,
      sort,
      limit,
      actions,
    },
    skipped,
  };
}
