/**
 * A LIST (target) as views see it: which filters, columns and sorts it has. The app describes each list once
 * (`ListSpec`, static) and supplies per-request facts (`ListContext`: the company's custom fields, ids that still
 * exist, filters this person may not use). Everything here is pure.
 *
 * Degradation rule: a definition is always checked against the CURRENT list and context. Whatever no longer fits
 * (a removed or archived custom field, a deleted service, an option that is gone, a column the list dropped) is left
 * out of the effective view and counted in `dropped` – the view keeps working with what is left. Nothing is
 * rewritten in storage, so an archived field that is restored comes back in the view.
 */
import { isDateValue, resolveDate, toRelative } from "./dates";
import {
  CUSTOM_FIELD_PREFIX,
  customFieldKey,
  isCustomFieldName,
  VIEW_DEFINITION_VERSION,
  type ViewDefinition,
  type ViewFilter,
  type ViewSort,
} from "./definition";

export type FilterSpec =
  /** Free text (search), trimmed, at most `maxLength` characters. */
  | { name: string; kind: "text"; maxLength: number }
  /** One of fixed values (a status). */
  | { name: string; kind: "enum"; values: readonly string[] }
  /** Id of an object of the company (a service); valid ids come from the context at read time. */
  | { name: string; kind: "ref" }
  /** Local date, absolute or relative (see dates.ts). */
  | { name: string; kind: "date" };

export interface ColumnSpec {
  id: string;
  /** Always shown (the column that opens the object); cannot be hidden, may be moved. */
  fixed?: boolean;
}

export interface SortSpec {
  field: string;
  /** Direction used when only the field is given. */
  defaultDirection: "asc" | "desc";
}

export interface ListSpec {
  /** Resource type, e.g. `bookworks.booking`. */
  target: string;
  filters: readonly FilterSpec[];
  /** Built-in columns in their default order. */
  columns: readonly ColumnSpec[];
  /** Index in `columns` where the default custom-field columns go. */
  customFieldColumnsAt: number;
  sorts: readonly SortSpec[];
  defaultSort: ViewSort;
  /** Filters of the list with no view at all (e.g. upcoming bookings: `from = today`). */
  defaultFilters: readonly ViewFilter[];
  /** At most this many custom-field filters (combined with AND) … */
  maxCustomFieldFilters: number;
  /** … and custom-field columns. */
  maxCustomFieldColumns: number;
}

export interface ContextField {
  key: string;
  /** Whether `raw` is a usable filter value for this field (the custom-fields core decides). */
  acceptsFilter: (raw: string) => boolean;
  /** Shown by default (definition flag "show in list"). */
  inListByDefault: boolean;
}

export interface ListContext {
  /** Active (non-archived) custom fields of the company for this target, in display order. */
  customFields: readonly ContextField[];
  /** Valid ids per `ref` filter. A ref filter missing here accepts any id. */
  refs?: Readonly<Record<string, readonly string[]>>;
  /** Filters this person cannot use (an employee's own restriction applies instead) – ignored silently. */
  hiddenFilters?: readonly string[];
  /** Local "today" in the company's time zone, `YYYY-MM-DD`. */
  today: string;
}

export interface NormalizeResult {
  definition: ViewDefinition;
  /** Filters / columns / sort left out because they no longer fit (not counting hidden filters). */
  dropped: number;
}

function filterAccepts(spec: ListSpec, ctx: ListContext, f: ViewFilter): boolean {
  const key = customFieldKey(f.field);
  if (key !== null) return ctx.customFields.find((c) => c.key === key)?.acceptsFilter(f.value) ?? false;
  const fs = spec.filters.find((x) => x.name === f.field);
  if (!fs) return false;
  switch (fs.kind) {
    case "text":
      return f.value.trim().length > 0 && f.value.length <= fs.maxLength;
    case "enum":
      return fs.values.includes(f.value);
    case "date":
      return isDateValue(f.value);
    case "ref": {
      const ids = ctx.refs?.[fs.name];
      return ids ? ids.includes(f.value) : f.value.length > 0;
    }
  }
}

const builtInColumn = (spec: ListSpec, id: string) => spec.columns.find((c) => c.id === id);

/** The definition reduced to what the current list and context accept (see the module comment). */
export function normalizeDefinition(spec: ListSpec, ctx: ListContext, def: ViewDefinition): NormalizeResult {
  let dropped = 0;
  const hidden = new Set(ctx.hiddenFilters ?? []);
  const filters: ViewFilter[] = [];
  let cfFilters = 0;
  for (const f of def.filters) {
    if (hidden.has(f.field)) continue;
    if (!filterAccepts(spec, ctx, f) || filters.some((x) => x.field === f.field)) {
      dropped++;
      continue;
    }
    if (isCustomFieldName(f.field)) {
      if (cfFilters >= spec.maxCustomFieldFilters) {
        dropped++;
        continue;
      }
      cfFilters++;
    }
    filters.push(f.field === "q" ? { ...f, value: f.value.trim() } : f);
  }

  let columns: string[] | null = null;
  if (def.columns) {
    const cs: string[] = [];
    let cfColumns = 0;
    for (const c of def.columns) {
      const key = customFieldKey(c);
      const ok = key !== null ? ctx.customFields.some((x) => x.key === key) && cfColumns < spec.maxCustomFieldColumns : !!builtInColumn(spec, c);
      if (!ok || cs.includes(c)) {
        dropped++;
        continue;
      }
      if (key !== null) cfColumns++;
      cs.push(c);
    }
    // Fixed columns cannot be hidden: put back in front when missing.
    const missingFixed = spec.columns.filter((c) => c.fixed && !cs.includes(c.id)).map((c) => c.id);
    columns = [...missingFixed, ...cs];
    if (columns.length === missingFixed.length && cs.length === 0) columns = null;
  }

  let sort: ViewSort | null = null;
  if (def.sort) {
    if (spec.sorts.some((s) => s.field === def.sort!.field)) sort = def.sort;
    else dropped++;
  }
  return { definition: { version: VIEW_DEFINITION_VERSION, filters, columns, sort }, dropped };
}

/** A problem that makes a definition unacceptable for WRITING; `path` is a JSON Pointer into the definition. */
export type ListIssue =
  | { path: string; code: "filter_unavailable" | "invalid_filter"; field: string }
  | { path: string; code: "too_many_custom_field_filters" | "too_many_custom_field_columns"; max: number }
  | { path: string; code: "unknown_column"; column: string }
  | { path: string; code: "invalid_sort"; field: string };

/** Problems of a definition against the CURRENT list and context (unknown names, invalid values) – for writers. */
export function listIssues(spec: ListSpec, ctx: ListContext, def: ViewDefinition): ListIssue[] {
  const issues: ListIssue[] = [];
  const hidden = new Set(ctx.hiddenFilters ?? []);
  def.filters.forEach((f, i) => {
    if (hidden.has(f.field)) issues.push({ path: `/filters/${i}/field`, code: "filter_unavailable", field: f.field });
    else if (!filterAccepts(spec, ctx, f)) issues.push({ path: `/filters/${i}`, code: "invalid_filter", field: f.field });
  });
  if (def.filters.filter((f) => isCustomFieldName(f.field)).length > spec.maxCustomFieldFilters) {
    issues.push({ path: "/filters", code: "too_many_custom_field_filters", max: spec.maxCustomFieldFilters });
  }
  def.columns?.forEach((c, i) => {
    const key = customFieldKey(c);
    if (key !== null ? !ctx.customFields.some((x) => x.key === key) : !builtInColumn(spec, c)) issues.push({ path: `/columns/${i}`, code: "unknown_column", column: c });
  });
  if ((def.columns ?? []).filter(isCustomFieldName).length > spec.maxCustomFieldColumns) {
    issues.push({ path: "/columns", code: "too_many_custom_field_columns", max: spec.maxCustomFieldColumns });
  }
  if (def.sort && !spec.sorts.some((s) => s.field === def.sort!.field)) issues.push({ path: "/sort/field", code: "invalid_sort", field: def.sort.field });
  return issues;
}

/** Problems that make a definition unacceptable for WRITING (unknown names, invalid values) – English, for APIs. */
export function validateForList(spec: ListSpec, ctx: ListContext, def: ViewDefinition): string[] {
  return listIssues(spec, ctx, def).map((i) => {
    switch (i.code) {
      case "filter_unavailable":
        return `${i.path.replace(/\/field$/, "")}: filter ${i.field} is not available`;
      case "invalid_filter":
        return `${i.path}: invalid filter ${i.field}`;
      case "too_many_custom_field_filters":
        return `/filters: at most ${i.max} custom field filters`;
      case "unknown_column":
        return `${i.path}: unknown column ${i.column}`;
      case "too_many_custom_field_columns":
        return `/columns: at most ${i.max} custom field columns`;
      case "invalid_sort":
        return `/sort: cannot sort by ${i.field}`;
    }
  });
}

/** Columns actually shown, in order (built-in ids and `cf.<key>`). `null` columns = the list default. */
export function resolveColumns(spec: ListSpec, ctx: ListContext, def: ViewDefinition): string[] {
  if (def.columns) return def.columns;
  const cf = ctx.customFields
    .filter((c) => c.inListByDefault)
    .slice(0, spec.maxCustomFieldColumns)
    .map((c) => `${CUSTOM_FIELD_PREFIX}${c.key}`);
  const built = spec.columns.map((c) => c.id);
  return [...built.slice(0, spec.customFieldColumnsAt), ...cf, ...built.slice(spec.customFieldColumnsAt)];
}

export const resolveSort = (spec: ListSpec, def: ViewDefinition): ViewSort => def.sort ?? spec.defaultSort;

/** Filter values by field with dates resolved to absolute dates (what the list actually queries). */
export function resolveFilters(spec: ListSpec, ctx: ListContext, def: ViewDefinition): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of def.filters) {
    const fs = spec.filters.find((x) => x.name === f.field);
    out.set(f.field, fs?.kind === "date" ? (resolveDate(f.value, ctx.today) ?? f.value) : f.value);
  }
  return out;
}

/** Whether two (normalized) definitions show the same list today. */
export function sameView(spec: ListSpec, ctx: ListContext, a: ViewDefinition, b: ViewDefinition): boolean {
  const fa = resolveFilters(spec, ctx, a);
  const fb = resolveFilters(spec, ctx, b);
  if (fa.size !== fb.size || [...fa].some(([k, v]) => fb.get(k) !== v)) return false;
  const ca = resolveColumns(spec, ctx, a);
  const cb = resolveColumns(spec, ctx, b);
  if (ca.length !== cb.length || ca.some((c, i) => cb[i] !== c)) return false;
  const sa = resolveSort(spec, a);
  const sb = resolveSort(spec, b);
  return sa.field === sb.field && sa.direction === sb.direction;
}

/** Absolute date filters turned into dates relative to `today` (saving "today's" list as "Dzisiaj"). */
export function relativizeDates(spec: ListSpec, def: ViewDefinition, today: string): ViewDefinition {
  return {
    ...def,
    filters: def.filters.map((f) => {
      const fs = spec.filters.find((x) => x.name === f.field);
      return fs?.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(f.value) ? { ...f, value: toRelative(f.value, today) } : f;
    }),
  };
}

/** Whether the definition has absolute date filters (editors then offer `relativizeDates`). */
export const hasAbsoluteDates = (spec: ListSpec, def: ViewDefinition) =>
  def.filters.some((f) => spec.filters.find((x) => x.name === f.field)?.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(f.value));

/** A definition with every reference to one custom field removed (the field was deleted). */
export function withoutCustomField(def: ViewDefinition, key: string): ViewDefinition {
  const name = `${CUSTOM_FIELD_PREFIX}${key}`;
  const columns = def.columns ? def.columns.filter((c) => c !== name) : null;
  return {
    ...def,
    filters: def.filters.filter((f) => f.field !== name),
    columns: columns && columns.length > 0 ? columns : null,
    sort: def.sort?.field === name ? null : def.sort,
  };
}

/** Whether a definition mentions a custom field at all. */
export const mentionsCustomField = (def: ViewDefinition, key: string) => {
  const name = `${CUSTOM_FIELD_PREFIX}${key}`;
  return def.filters.some((f) => f.field === name) || !!def.columns?.includes(name) || def.sort?.field === name;
};
