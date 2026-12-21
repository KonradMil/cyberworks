/**
 * The saved-view DEFINITION – a public, versioned JSON format (see index.ts for the documented shape).
 *
 * Two readers:
 * - `viewDefinitionSchema` (strict) for WRITES: an editor, the API or an AI assistant sending a definition gets a
 *   precise error instead of a silently trimmed view;
 * - `readDefinition` (lenient) for STORED definitions: whatever still parses is kept, item by item, so a view
 *   written by a newer editor or damaged by hand never breaks the list it belongs to.
 */
import { z } from "zod";

/** Current version of the format. A change that old readers cannot ignore = a new version + a migration below. */
export const VIEW_DEFINITION_VERSION = 1;

export const VIEW_LIMITS = {
  nameLength: 60,
  filters: 20,
  columns: 30,
  filterValueLength: 1000,
  fieldNameLength: 50,
} as const;

/**
 * A filter / column / sort field name: a list's own name (`status`, `lastVisit`) or a custom field `cf.<key>`
 * (custom field keys are `[a-z][a-z0-9_]*`, at most 40 characters).
 */
export const FIELD_NAME_RE = /^(cf\.[a-z][a-z0-9_]*|[a-z][a-zA-Z0-9_]*)$/;
export const CUSTOM_FIELD_PREFIX = "cf.";

export const isCustomFieldName = (name: string) => name.startsWith(CUSTOM_FIELD_PREFIX);
export const customFieldKey = (name: string) => (isCustomFieldName(name) ? name.slice(CUSTOM_FIELD_PREFIX.length) : null);

const fieldName = z.string().max(VIEW_LIMITS.fieldNameLength).regex(FIELD_NAME_RE);

export const viewFilterSchema = z.strictObject({
  field: fieldName,
  value: z.string().trim().min(1).max(VIEW_LIMITS.filterValueLength),
});

export const viewSortSchema = z.strictObject({
  field: fieldName,
  direction: z.enum(["asc", "desc"]),
});

export const viewDefinitionSchema = z.strictObject({
  version: z.literal(VIEW_DEFINITION_VERSION),
  filters: z
    .array(viewFilterSchema)
    .max(VIEW_LIMITS.filters)
    .refine((fs) => new Set(fs.map((f) => f.field)).size === fs.length, { message: "each filter field may appear once" }),
  columns: z
    .array(fieldName)
    .min(1)
    .max(VIEW_LIMITS.columns)
    .refine((cs) => new Set(cs).size === cs.length, { message: "duplicate column" })
    .nullable(),
  sort: viewSortSchema.nullable(),
});

export type ViewFilter = z.infer<typeof viewFilterSchema>;
export type ViewSort = z.infer<typeof viewSortSchema>;
export type ViewDefinition = z.infer<typeof viewDefinitionSchema>;

/** A definition that changes nothing: the list's own defaults. */
export const emptyDefinition = (): ViewDefinition => ({ version: VIEW_DEFINITION_VERSION, filters: [], columns: null, sort: null });

export const viewNameSchema = z.string().trim().min(1).max(VIEW_LIMITS.nameLength);

export type ReadResult =
  | { ok: true; definition: ViewDefinition; /** Items that did not parse and were left out. */ skipped: number }
  /** A version this code does not know (written by a newer app): the list falls back to its defaults. */
  | { ok: false; reason: "unsupported_version" | "not_a_definition" };

/**
 * Migrations from older versions, keyed by the version they upgrade FROM. None yet: version 1 is the first.
 * Each returns a raw object of the next version (validated afterwards like any stored definition).
 */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

/**
 * Lenient reader of a stored definition. Never throws: invalid items are skipped (and counted), a missing part
 * means "list default".
 */
export function readDefinition(raw: unknown): ReadResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not_a_definition" };
  let obj = raw as Record<string, unknown>;
  const versionOf = (o: Record<string, unknown>) => (typeof o.version === "number" && Number.isInteger(o.version) && o.version >= 1 ? o.version : null);
  let version = versionOf(obj);
  if (version === null) return { ok: false, reason: "not_a_definition" };
  while (version < VIEW_DEFINITION_VERSION) {
    const migrate = MIGRATIONS[version];
    if (!migrate) return { ok: false, reason: "not_a_definition" };
    obj = migrate(obj);
    const next: number | null = versionOf(obj);
    if (next === null || next <= version) return { ok: false, reason: "not_a_definition" };
    version = next;
  }
  if (version !== VIEW_DEFINITION_VERSION) return { ok: false, reason: "unsupported_version" };

  let skipped = 0;
  const filters: ViewFilter[] = [];
  if (Array.isArray(obj.filters)) {
    for (const item of obj.filters) {
      const f = viewFilterSchema.safeParse(item);
      if (f.success && !filters.some((x) => x.field === f.data.field) && filters.length < VIEW_LIMITS.filters) filters.push(f.data);
      else skipped++;
    }
  } else if (obj.filters !== undefined) skipped++;

  let columns: string[] | null = null;
  if (Array.isArray(obj.columns)) {
    const cs: string[] = [];
    for (const item of obj.columns) {
      const c = fieldName.safeParse(item);
      if (c.success && !cs.includes(c.data) && cs.length < VIEW_LIMITS.columns) cs.push(c.data);
      else skipped++;
    }
    columns = cs.length > 0 ? cs : null;
  } else if (obj.columns !== undefined && obj.columns !== null) skipped++;

  let sort: ViewSort | null = null;
  if (obj.sort !== undefined && obj.sort !== null) {
    const s = viewSortSchema.safeParse(obj.sort);
    if (s.success) sort = s.data;
    else skipped++;
  }
  return { ok: true, definition: { version: VIEW_DEFINITION_VERSION, filters, columns, sort }, skipped };
}
