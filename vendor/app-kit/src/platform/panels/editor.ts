/**
 * Data for the panel editor (settings, managers only): what can be a source, the containers of a scope (TableWorks
 * tables), and column candidates from the container's field definitions plus a sample of real objects. Everything is
 * read with a token on behalf of the editing person – the editor offers what they can see.
 */
import {
  canSearch,
  containerFields,
  containerName,
  containerParentName,
  createActionsFor,
  displayValue,
  formatForFieldType,
  isReadable,
  panelProblems,
  parsePanelRef,
  pathLabel,
  samplePaths,
  scopeCandidates,
  VALUES_PREFIX,
  type ColumnFormat,
  type DisplayValue,
  type PanelDefinition,
  type PanelProblem,
  type ScopeCandidate,
} from "../../panels";
import type { LinkViewer } from "../links/service";
import type { AppApiCall } from "../portal/app-api";
import type { PortalClient } from "../portal/client";
import { AppApiError, PortalError } from "../portal/errors";
import type { CatalogApp } from "../portal/types";
import { getObject, listObjects } from "./remote";

const EDITOR_TIMEOUT_MS = 8_000;
const SCOPE_OPTIONS_MAX = 200;
const SAMPLE_SIZE = 5;
const HIDDEN_PATHS = new Set(["title", "values", "customFields", "createdAt"]);

export interface PanelEditorDeps<V extends LinkViewer> {
  portal: PortalClient;
  requires: readonly string[];
  subjectOf(viewer: V): Promise<string>;
  locale?: string;
  /** Polish labels of common paths (`updatedAt` → "Ostatnia zmiana") – the app's i18n. */
  pathLabels?: Readonly<Record<string, string>>;
  log?: (entry: Record<string, unknown>) => void;
}

export interface SourceOption {
  app: string;
  appName: string;
  type: string;
  typeTitle: string;
  canLink: boolean;
  scopes: ScopeCandidate[];
  createActions: Array<{ name: string; title: string }>;
}

export type EditorSources = { state: "ready"; sources: SourceOption[] } | { state: "portal_unavailable" };

export interface PanelsOverview {
  /** Problems per panel id; null = the portal did not answer (unknown). */
  problems: Record<string, PanelProblem[]> | null;
  appNames: Record<string, string>;
  typeTitles: Record<string, string>;
}

export type EditorErrorCode = "portal_unavailable" | "not_found" | "no_access" | "unavailable";
export type EditorResult<T> = { ok: true; data: T } | { ok: false; error: EditorErrorCode };

export interface ScopeOption {
  ref: string;
  label: string;
  parent: string | null;
}

export interface ColumnOption {
  path: string;
  label: string;
  format: ColumnFormat;
  /** A real value from the sample (display), if any object has one. */
  sample: DisplayValue | null;
}

export interface ColumnOptions {
  columns: ColumnOption[];
  sampled: number;
  /** Name of the container when the scope was given (the editor prefills the title with it). */
  containerLabel: string | null;
}

/** Other apps' resources a panel can show: readable object by object with a scope the host app declares. */
export function sourceOptions(catalog: readonly CatalogApp[], requires: readonly string[], self: string): SourceOption[] {
  return catalog
    .filter((a) => a.app !== self)
    .flatMap((a) =>
      a.resources
        .filter((r) => r.type.startsWith(`${a.app}.`) && isReadable(r, requires))
        .map((r) => ({
          app: a.app,
          appName: a.name,
          type: r.type,
          typeTitle: r.title ?? r.name,
          canLink: canSearch(r),
          scopes: scopeCandidates(a, r.type, requires),
          createActions: createActionsFor(a, r.type, requires).map((x) => ({ name: x.name, title: x.title ?? x.name })),
        })),
    );
}

export function createPanelEditor<V extends LinkViewer>(deps: PanelEditorDeps<V>) {
  const self = deps.portal.ownApp;
  const locale = deps.locale ?? "pl-PL";

  async function remote(viewer: V, subject: string, app: CatalogApp, scopes: string[]): Promise<AppApiCall> {
    const call = await deps.portal.appCall(viewer.organizationId, app.app, { subject, scopes: [...new Set(scopes)], apiBase: app.apiBase });
    return { ...call, timeoutMs: EDITOR_TIMEOUT_MS };
  }

  async function loadEditorSources(viewer: V): Promise<EditorSources> {
    try {
      return { state: "ready", sources: sourceOptions(await deps.portal.getCatalog(viewer.organizationId), deps.requires, self) };
    } catch (e) {
      if (PortalError.is(e)) return { state: "portal_unavailable" };
      throw e;
    }
  }

  /** What the settings list shows about stored panels: problems with the company's apps right now, display names. */
  async function panelsOverview(viewer: V, defs: ReadonlyArray<{ id: string; def: PanelDefinition }>): Promise<PanelsOverview> {
    let catalog: CatalogApp[];
    try {
      catalog = await deps.portal.getCatalog(viewer.organizationId);
    } catch (e) {
      if (PortalError.is(e)) return { problems: null, appNames: {}, typeTitles: {} };
      throw e;
    }
    return {
      problems: Object.fromEntries(defs.map((d) => [d.id, panelProblems(d.def, catalog, deps.requires)])),
      appNames: Object.fromEntries(catalog.map((a) => [a.app, a.name])),
      typeTitles: Object.fromEntries(catalog.flatMap((a) => a.resources.map((r) => [r.type, r.title ?? r.name]))),
    };
  }

  async function withSource<T>(viewer: V, type: string, fn: (ctx: { app: CatalogApp; option: SourceOption; subject: string }) => Promise<T>): Promise<EditorResult<T>> {
    let catalog: CatalogApp[];
    try {
      catalog = await deps.portal.getCatalog(viewer.organizationId);
    } catch (e) {
      if (PortalError.is(e)) return { ok: false, error: "portal_unavailable" };
      throw e;
    }
    const option = sourceOptions(catalog, deps.requires, self).find((o) => o.type === type);
    const app = option ? catalog.find((a) => a.app === option.app) : undefined;
    if (!option || !app) return { ok: false, error: "not_found" };
    try {
      return { ok: true, data: await fn({ app, option, subject: await deps.subjectOf(viewer) }) };
    } catch (e) {
      if (AppApiError.is(e)) {
        if (e.code !== "no_access") deps.log?.({ level: "warn", evt: "panels.editor_failed", app: app.app, error: e.message });
        return { ok: false, error: e.code === "no_access" ? "no_access" : "unavailable" };
      }
      throw e;
    }
  }

  /** Containers of a scope property (TableWorks tables the person can see), by name. */
  function loadScopeOptions(viewer: V, type: string, property: string): Promise<EditorResult<ScopeOption[]>> {
    return withSource(viewer, type, async ({ app, option, subject }) => {
      const scope = option.scopes.find((s) => s.property === property);
      if (!scope) return [];
      const container = app.resources.find((r) => r.type === scope.type)!;
      const objects = await listObjects(await remote(viewer, subject, app, [container.readScope!]), scope.collection, {}, SCOPE_OPTIONS_MAX);
      return objects
        .filter((o) => typeof o.ref === "string" && parsePanelRef(o.ref))
        .map((o) => ({ ref: o.ref as string, label: containerName(o) ?? String(o.id ?? ""), parent: containerParentName(o) }))
        .sort((a, b) => (a.parent ?? "").localeCompare(b.parent ?? "", "pl") || a.label.localeCompare(b.label, "pl"));
    });
  }

  /**
   * Column candidates for a source: named fields of the container (`values.<field id>`) first, then other properties
   * found on a sample of real objects (`status`, `list.name`, `updatedAt`), each with a sample value.
   */
  function loadColumnOptions(viewer: V, timeZone: string, source: { type: string; scope: { property: string; ref: string } | null }): Promise<EditorResult<ColumnOptions>> {
    return withSource(viewer, source.type, async ({ app, option, subject }) => {
      const resource = app.resources.find((r) => r.type === source.type)!;
      const scope = source.scope ? option.scopes.find((s) => s.property === source.scope!.property) : undefined;
      const scopes = [resource.readScope!, ...(scope ? [app.resources.find((r) => r.type === scope.type)!.readScope!] : [])];
      const call = await remote(viewer, subject, app, scopes);
      const containerId = source.scope ? parsePanelRef(source.scope.ref)?.id : undefined;
      const [container, samples] = await Promise.all([
        scope && containerId ? getObject(call, scope.collection, containerId) : Promise.resolve(null),
        scope?.filter && containerId ? listObjects(call, resource.collection!, { [scope.filter]: containerId }, SAMPLE_SIZE) : listObjects(call, resource.collection!, {}, SAMPLE_SIZE),
      ]);
      const fmt = { locale, timeZone };
      const sampleOf = (path: string, format: ColumnFormat) => {
        for (const o of samples) {
          const v = displayValue(o, { path, format }, fmt);
          if (v.kind !== "missing" && v.kind !== "empty") return v;
        }
        return null;
      };
      const out: ColumnOption[] = [];
      for (const f of containerFields(container) ?? []) {
        if (f.primary) continue; // the record's title – always the first column
        const path = `${VALUES_PREFIX}${f.id}`;
        const format = formatForFieldType(f.type);
        out.push({ path, label: f.name, format, sample: sampleOf(path, format) });
      }
      for (const { path } of samplePaths(samples)) {
        const root = path.split(".")[0]!;
        if (HIDDEN_PATHS.has(root) || (scope && root === scope.property) || out.some((c) => c.path === path)) continue;
        out.push({ path, label: pathLabel(app, resource, path, deps.pathLabels ?? {}) ?? path, format: "auto", sample: sampleOf(path, "auto") });
      }
      return { columns: out, sampled: samples.length, containerLabel: containerName(container) };
    });
  }

  return { loadEditorSources, panelsOverview, loadScopeOptions, loadColumnOptions };
}
