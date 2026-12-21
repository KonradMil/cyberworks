/**
 * The list's URL carries the chosen view plus unsaved changes on top of it, so links are shareable and the back
 * button works with plain GET navigation:
 *
 *   ?view=<id>                         the view as saved
 *   &ff=1&status=confirmed&cf.plate=…  filters changed: the COMPLETE filter set (absent = no filter); `ff=1` marks it
 *                                      when every filter was cleared. Without `ff`, any known filter param also counts.
 *   &cols=when,customer,cf.plate       columns changed (order = display order)
 *   &sort=start&dir=desc               sort changed
 *   &page=2
 *
 * Without `view`, filters come from the params alone (the list's own URLs from before views keep working).
 */
import { resolveDate } from "./dates";
import { CUSTOM_FIELD_PREFIX, emptyDefinition, FIELD_NAME_RE, VIEW_DEFINITION_VERSION, type ViewDefinition, type ViewFilter } from "./definition";
import type { ListContext, ListSpec } from "./list";
import { resolveColumns, resolveFilters, resolveSort } from "./list";

export const VIEW_PARAM = "view";
export const FULL_FILTERS_PARAM = "ff";
export const COLUMNS_PARAM = "cols";
export const SORT_PARAM = "sort";
export const DIR_PARAM = "dir";
export const PAGE_PARAM = "page";

export type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function isFilterParam(spec: ListSpec, key: string) {
  return spec.filters.some((f) => f.name === key) || (key.startsWith(CUSTOM_FIELD_PREFIX) && FIELD_NAME_RE.test(key));
}

/** Whether the params carry their own filter set (otherwise the view's filters apply). */
export function hasFilterParams(spec: ListSpec, params: Params): boolean {
  return one(params[FULL_FILTERS_PARAM]) === "1" || Object.keys(params).some((k) => isFilterParam(spec, k));
}

/**
 * The definition shown for these params on top of `base` (the chosen view, or the list default). Not normalized –
 * pass the result through `normalizeDefinition`. A date param equal to what a relative base date means today keeps
 * the relative form (submitting the filter form unchanged does not turn "today" into a fixed date).
 */
export function definitionFromParams(spec: ListSpec, ctx: Pick<ListContext, "today">, base: ViewDefinition, params: Params): ViewDefinition {
  let filters: ViewFilter[] = base.filters;
  if (hasFilterParams(spec, params)) {
    filters = [];
    const keys = [...spec.filters.map((f) => f.name), ...Object.keys(params).filter((k) => k.startsWith(CUSTOM_FIELD_PREFIX) && FIELD_NAME_RE.test(k)).sort()];
    for (const field of keys) {
      const value = (one(params[field]) ?? "").trim();
      if (!value) continue;
      const kind = spec.filters.find((f) => f.name === field)?.kind;
      const prev = base.filters.find((f) => f.field === field);
      if (kind === "date" && prev && prev.value !== value && resolveDate(prev.value, ctx.today) === value) filters.push(prev);
      else filters.push({ field, value });
    }
    // Keep the base's order for unchanged fields (stable comparisons and saved JSON).
    const order = (f: ViewFilter) => {
      const i = base.filters.findIndex((b) => b.field === f.field);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    filters = filters.map((f, i) => ({ f, i })).sort((a, b) => order(a.f) - order(b.f) || a.i - b.i).map((x) => x.f);
  }

  let columns = base.columns;
  const cols = one(params[COLUMNS_PARAM]);
  if (cols !== undefined) {
    const list = cols.split(",").map((c) => c.trim()).filter((c) => FIELD_NAME_RE.test(c));
    columns = list.length > 0 ? [...new Set(list)] : null;
  }

  let sort = base.sort;
  const field = one(params[SORT_PARAM]);
  if (field && FIELD_NAME_RE.test(field)) {
    const dir = one(params[DIR_PARAM]);
    const spec1 = spec.sorts.find((s) => s.field === field);
    sort = { field, direction: dir === "asc" || dir === "desc" ? dir : (spec1?.defaultDirection ?? "asc") };
  }
  return { version: VIEW_DEFINITION_VERSION, filters, columns, sort };
}

export function pageFromParams(params: Params): number {
  const n = Number.parseInt(one(params[PAGE_PARAM]) ?? "1", 10);
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? n : 1;
}

/**
 * URL params for showing `current` on top of `base` (only what differs), with the view id and page. Both
 * definitions must be normalized against the same context.
 */
export function paramsFor(
  spec: ListSpec,
  ctx: ListContext,
  opts: { viewId: string | null; base: ViewDefinition; current: ViewDefinition; page?: number },
): URLSearchParams {
  const p = new URLSearchParams();
  if (opts.viewId) p.set(VIEW_PARAM, opts.viewId);
  const { base, current } = opts;
  const fb = resolveFilters(spec, ctx, base);
  const fc = resolveFilters(spec, ctx, current);
  const filtersDiffer = fb.size !== fc.size || [...fc].some(([k, v]) => fb.get(k) !== v);
  if (filtersDiffer) {
    p.set(FULL_FILTERS_PARAM, "1");
    for (const f of current.filters) p.set(f.field, f.value);
  }
  const cb = resolveColumns(spec, ctx, base);
  const cc = resolveColumns(spec, ctx, current);
  if (cb.length !== cc.length || cc.some((c, i) => cb[i] !== c)) p.set(COLUMNS_PARAM, cc.join(","));
  const sb = resolveSort(spec, base);
  const sc = resolveSort(spec, current);
  if (sb.field !== sc.field || sb.direction !== sc.direction) {
    p.set(SORT_PARAM, sc.field);
    p.set(DIR_PARAM, sc.direction);
  }
  if (opts.page && opts.page > 1) p.set(PAGE_PARAM, String(opts.page));
  return p;
}

/** The list's own default (no saved view). */
export function listDefault(spec: ListSpec): ViewDefinition {
  return { ...emptyDefinition(), filters: [...spec.defaultFilters] };
}
