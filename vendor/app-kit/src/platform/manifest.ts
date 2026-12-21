/**
 * The app manifest (contract §4): types, a builder and the SAME validation the portal applies when it reads a
 * manifest (portal `src/server/platform/manifest.ts`, `parseManifest`). Run `validateManifest` in a test of every app
 * so a manifest the portal would refuse never ships.
 *
 * The builder is low-level (JSON in, JSON out); `createPlatformApi` (handlers.ts) generates the input from the
 * resource registry, the action registry and the event catalogue, so the manifest cannot drift from the API.
 */
import { z } from "zod";

export const MANIFEST_VERSION = 1;

/** Platform scope: `{app}:{collection}:{access}`. */
export const PLATFORM_SCOPE_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]:[a-z][a-z0-9_]*:(read|write)$/;
/** Event type: `{app}.{name}.{verb}` (at least two segments after the app key), lower-case. */
export const EVENT_TYPE_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9](\.[a-z][a-z0-9_]*){2,4}$/;
/** A `subscriptions` entry: an event type of another app, or an app wildcard `{app}.*` (never a bare `*`). */
export const SUBSCRIPTION_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9](\.\*|(\.[a-z][a-z0-9_]*){2,4})$/;
/** Action name: `{app}.{resource name}.{verb}` – exactly three segments, also a safe URL path segment. */
export const ACTION_NAME_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]\.[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$/;
/** Picker hint on an input property holding the id of one of the app's own objects (§4). */
export const RESOURCE_HINT = "x-mikroapps-resource";
/** §4: an object property whose KEYS come from another object picked in the same input. */
export const KEYS_FROM_HINT = "x-mikroapps-keys-from";
/** §4: the allowed VALUES of a string property come from another object picked in the same input. */
export const VALUES_FROM_HINT = "x-mikroapps-values-from";
/** §5a.5: wildcards an app lists in `requires` to call the company's connectors (`x-<key>` pseudo-apps). */
export const CONNECTOR_REQUIRES_READ = "x-*:tools:read";
export const CONNECTOR_REQUIRES_WRITE = "x-*:tools:write";
export const CONNECTOR_REQUIRES = [CONNECTOR_REQUIRES_READ, CONNECTOR_REQUIRES_WRITE] as const;
/** Pseudo-app keys of company connectors start with this (real app keys never do). */
export const CONNECTOR_APP_PREFIX = "x-";
/** §5a.3: an app metric `{app}.{name}` or `{app}.{group}.{name}`. */
export const APP_METRIC_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9](\.[a-z][a-z0-9_]{0,63}){1,2}$/;
export const USAGE_UNITS = ["count", "request", "run", "step", "message", "item"] as const;
export type UsageUnit = (typeof USAGE_UNITS)[number];
export const MAX_USAGE_METRICS = 50;
/** `client_id` of tokens the portal mints for its own pages (§3.8) – treat like any other client id. */
export const PORTAL_CLIENT_ID = "mikroapps:portal";
export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** Portal limit of one action's input (and output) JSON Schema, serialised: 64 KiB (raised from 32 KiB in 0.3.0). */
export const MAX_ACTION_SCHEMA_BYTES = 64 * 1024;

export type JsonSchema = Record<string, unknown>;

export interface ManifestScope {
  name: string;
  access: "read" | "write";
  personalData: boolean;
  /** Polish, user-facing (consent screen). */
  title: string;
  description: string;
}

export interface ManifestFilter {
  name: string;
  description: string;
  schema: JsonSchema;
  repeatable?: boolean;
  maxValues?: number;
}

export type ResourceOperation = "list" | "get" | "resolve" | "search";

export interface ManifestResource {
  type: string;
  name: string;
  collection: string;
  title: string;
  readScope: string;
  personalData: boolean;
  operations: ResourceOperation[];
  filters: ManifestFilter[];
  searchFilters?: ManifestFilter[];
  schema: JsonSchema;
}

export interface ManifestEvent {
  type: string;
  version: number;
  title: string;
  resource: string;
  fields: JsonSchema;
  scope: string;
}

export interface ManifestAction {
  name: string;
  title: string;
  description: string;
  effect: "read" | "write" | "irreversible";
  scope: string;
  input: JsonSchema;
  resource?: string;
  output?: JsonSchema;
}

export interface ExtensionPoint {
  kind: "custom_fields" | "view" | "panel" | "automation" | (string & {});
  target: string;
  name: string;
  title: string;
  /** §3.7 `custom_fields`: the definitions live in this resource type instead of `/custom-fields` (TableWorks). */
  definitions?: string;
  /** §3.7 `custom_fields`: definitions belong to this container resource type (KanbanWorks: per board). */
  scope?: string;
  [key: string]: unknown;
}

/** §5a.3: a usage metric the app reports. */
export interface ManifestUsageMetric {
  name: string;
  /** Polish, shown in the portal. */
  title: string;
  unit?: UsageUnit;
}

export interface Manifest {
  manifestVersion: 1;
  app: string;
  name: string;
  apiBase: string;
  scopes: ManifestScope[];
  resources: ManifestResource[];
  events: ManifestEvent[];
  actions: ManifestAction[];
  requires: string[];
  subscriptions: string[];
  extensionPoints: ExtensionPoint[];
  usageMetrics: ManifestUsageMetric[];
}

export interface ManifestInput {
  app: string;
  name: string;
  apiBase: string;
  scopes: readonly ManifestScope[];
  resources: readonly ManifestResource[];
  events?: readonly ManifestEvent[];
  actions?: readonly ManifestAction[];
  requires?: readonly string[];
  subscriptions?: readonly string[];
  extensionPoints?: readonly ExtensionPoint[];
  usageMetrics?: readonly ManifestUsageMetric[];
}

/** `apiBase` must equal the token audience: the portal issues tokens only for `resource` = a manifest's `apiBase`. */
export function buildManifest(input: ManifestInput): Manifest {
  return {
    manifestVersion: MANIFEST_VERSION,
    app: input.app,
    name: input.name,
    apiBase: input.apiBase.replace(/\/+$/, ""),
    scopes: [...input.scopes],
    resources: [...input.resources],
    events: [...(input.events ?? [])],
    actions: [...(input.actions ?? [])],
    requires: [...new Set(input.requires ?? [])].sort(),
    subscriptions: [...new Set(input.subscriptions ?? [])],
    extensionPoints: [...(input.extensionPoints ?? [])],
    usageMetrics: [...(input.usageMetrics ?? [])],
  };
}

/** The conventional usage metrics (the default plan has limits for them, integration guide §16.1). */
export function standardUsageMetrics(app: string): ManifestUsageMetric[] {
  return [
    { name: `${app}.api_requests`, title: "Zapytania API", unit: "request" },
    { name: `${app}.automation_runs`, title: "Uruchomienia automatyzacji", unit: "run" },
    { name: `${app}.automation_steps`, title: "Kroki automatyzacji", unit: "step" },
  ];
}

/** Is this a requires entry the portal accepts (a scope, or a connector wildcard)? */
export const isRequiresEntry = (v: string) => PLATFORM_SCOPE_RE.test(v) || (CONNECTOR_REQUIRES as readonly string[]).includes(v);

/** Does a `subscriptions` list cover this event type (exactly, or by its app's wildcard `{app}.*`)? */
export function isSubscribed(subscriptions: readonly string[], eventType: string): boolean {
  const app = eventType.split(".", 1)[0]!;
  return subscriptions.includes(eventType) || subscriptions.includes(`${app}.*`);
}

// ---------------------------------------------------------------------------
// Validation – identical rules to the portal's `parseManifest`
// ---------------------------------------------------------------------------

const scopeSchema = z.looseObject({
  name: z.string().regex(PLATFORM_SCOPE_RE),
  access: z.enum(["read", "write"]),
  personalData: z.boolean().default(false),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
});

const eventSchema = z.looseObject({
  type: z.string().regex(EVENT_TYPE_RE),
  version: z.number().int().min(1).max(1000),
  title: z.string().trim().min(1).max(120),
  resource: z.string().max(120).optional(),
  fields: z.looseObject({ properties: z.record(z.string(), z.unknown()).optional() }).default({}),
  scope: z.string().regex(PLATFORM_SCOPE_RE),
});

const actionSchema = z.looseObject({
  name: z.string().regex(ACTION_NAME_RE, "must be {app}.{resource}.{verb} (lower-case, [a-z][a-z0-9_]* segments)"),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(""),
  effect: z.enum(["read", "write", "irreversible"]),
  scope: z.string().regex(PLATFORM_SCOPE_RE),
  input: z.looseObject({
    type: z.literal("object", 'input must be a JSON Schema of type "object"'),
    additionalProperties: z.literal(false, "input must set additionalProperties: false"),
    properties: z.record(z.string(), z.unknown()).optional(),
  }),
  resource: z.string().max(120).optional(),
  output: z.record(z.string(), z.unknown()).optional(),
});

export const manifestSchema = z.looseObject({
  manifestVersion: z.literal(1),
  app: z.string(),
  name: z.string().trim().min(1).max(80),
  apiBase: z.string(),
  scopes: z.array(scopeSchema).max(500),
  resources: z.array(z.looseObject({ type: z.string(), name: z.string(), collection: z.string(), title: z.string() })).max(500),
  events: z.array(eventSchema).max(500).default([]),
  subscriptions: z
    .array(z.string().regex(SUBSCRIPTION_RE, "must be an event type {app}.{name}.{verb} or an app wildcard {app}.*"))
    .max(500)
    .default([]),
  actions: z.array(actionSchema).max(200).default([]),
  requires: z
    .array(z.string().refine(isRequiresEntry, `must be a scope {app}:{collection}:read|write, or ${CONNECTOR_REQUIRES.join(" / ")} (the company's connectors)`))
    .max(500)
    .default([]),
  extensionPoints: z.array(z.unknown()).default([]),
  /** Lenient (§5a.3): malformed or foreign entries are DROPPED (`usageMetricsOf`), never reject the manifest. */
  usageMetrics: z.array(z.unknown()).default([]),
});

const usageMetricSchema = z.looseObject({
  name: z.string().regex(APP_METRIC_RE),
  title: z.string().trim().min(1).max(120),
  unit: z.enum(USAGE_UNITS).default("count"),
});

/** The valid usage metrics of a manifest for `appKey` (first declaration of a name wins, at most 50) – as the portal reads them. */
export function usageMetricsOf(manifest: { usageMetrics?: readonly unknown[] } | null, appKey: string): Array<Required<ManifestUsageMetric>> {
  if (!manifest || appKey === "portal") return [];
  const out: Array<Required<ManifestUsageMetric>> = [];
  const seen = new Set<string>();
  for (const raw of manifest.usageMetrics ?? []) {
    const p = usageMetricSchema.safeParse(raw);
    if (!p.success || !p.data.name.startsWith(`${appKey}.`) || seen.has(p.data.name)) continue;
    seen.add(p.data.name);
    out.push({ name: p.data.name, title: p.data.title, unit: p.data.unit });
    if (out.length >= MAX_USAGE_METRICS) break;
  }
  return out;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

function resourceHintProblems(schema: unknown, resourceTypes: ReadonlySet<string>, path = "input"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((v, i) => resourceHintProblems(v, resourceTypes, `${path}[${i}]`));
  if (!schema || typeof schema !== "object") return [];
  const node = schema as Record<string, unknown>;
  const out: string[] = [];
  if (Object.hasOwn(node, RESOURCE_HINT)) {
    const hint = node[RESOURCE_HINT];
    const type = node.type;
    const isString = type === "string" || (Array.isArray(type) && type.includes("string"));
    if (typeof hint !== "string" || !resourceTypes.has(hint)) {
      out.push(`${path}: ${RESOURCE_HINT} must name a resource type declared in this manifest`);
    } else if (!isString) {
      out.push(`${path}: ${RESOURCE_HINT} is allowed only on a property of type "string"`);
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === RESOURCE_HINT) continue;
    out.push(...resourceHintProblems(v, resourceTypes, `${path}.${k.slice(0, 60)}`));
  }
  return out;
}

/**
 * Validates a manifest document as the portal does; throws `ManifestError` with the portal's reason. Returns the
 * normalised manifest (deduplicated subscriptions, sorted requires).
 */
export function validateManifest(raw: unknown, app: { key: string; apiBaseUrl: string }): z.infer<typeof manifestSchema> {
  if (Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8") > MAX_MANIFEST_BYTES) throw new ManifestError("manifest is larger than 1 MiB");
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ManifestError(`invalid manifest: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "unknown"}`);
  }
  const m = parsed.data;
  if (m.app !== app.key) throw new ManifestError(`manifest is for app "${m.app.slice(0, 60)}", expected "${app.key}"`);
  if (m.apiBase !== app.apiBaseUrl) throw new ManifestError("manifest apiBase does not match the registered API base URL");
  const foreign = m.scopes.find((s) => !s.name.startsWith(`${app.key}:`));
  if (foreign) throw new ManifestError(`scope "${foreign.name}" does not belong to app "${app.key}"`);
  if (new Set(m.scopes.map((s) => s.name)).size !== m.scopes.length) throw new ManifestError("duplicate scope names");
  const scopeNames = new Set(m.scopes.map((s) => s.name));
  const eventKeys = new Set<string>();
  for (const e of m.events) {
    if (!e.type.startsWith(`${app.key}.`)) throw new ManifestError(`event "${e.type}" does not belong to app "${app.key}"`);
    if (!scopeNames.has(e.scope)) throw new ManifestError(`event "${e.type}" uses an undeclared scope`);
    const k = `${e.type}@${e.version}`;
    if (eventKeys.has(k)) throw new ManifestError(`duplicate event "${k}"`);
    eventKeys.add(k);
  }
  if (m.subscriptions.includes(`${app.key}.*`)) {
    throw new ManifestError(`subscriptions: "${app.key}.*" – an app does not subscribe to its own events`);
  }
  m.subscriptions = [...new Set(m.subscriptions)];

  const writeScopes = new Set(m.scopes.filter((s) => s.access === "write").map((s) => s.name));
  const readScopes = new Set(m.scopes.filter((s) => s.access === "read").map((s) => s.name));
  const resourceTypes = new Set(m.resources.map((r) => r.type));
  const actionNames = new Set<string>();
  for (const a of m.actions) {
    if (!a.name.startsWith(`${app.key}.`)) throw new ManifestError(`action "${a.name}" does not belong to app "${app.key}"`);
    if (actionNames.has(a.name)) throw new ManifestError(`duplicate action "${a.name}"`);
    actionNames.add(a.name);
    if (a.effect === "read") {
      if (!readScopes.has(a.scope)) {
        throw new ManifestError(`action "${a.name}": a read-effect action's scope "${a.scope}" must be one of the app's own read scopes`);
      }
    } else if (!writeScopes.has(a.scope)) {
      throw new ManifestError(`action "${a.name}": scope "${a.scope}" is not one of the app's own write scopes`);
    }
    if (a.resource !== undefined && !resourceTypes.has(a.resource)) {
      throw new ManifestError(`action "${a.name}": resource "${a.resource.slice(0, 120)}" is not a declared resource type`);
    }
    const hintProblem = resourceHintProblems(a.input, resourceTypes)[0];
    if (hintProblem) throw new ManifestError(`action "${a.name}": ${hintProblem}`);
    if (Buffer.byteLength(JSON.stringify(a.input), "utf8") > MAX_ACTION_SCHEMA_BYTES) {
      throw new ManifestError(`action "${a.name}": input schema is larger than 64 KiB`);
    }
    if (a.output !== undefined && Buffer.byteLength(JSON.stringify(a.output), "utf8") > MAX_ACTION_SCHEMA_BYTES) {
      throw new ManifestError(`action "${a.name}": output schema is larger than 64 KiB`);
    }
  }
  for (const r of m.requires) {
    if (r.startsWith(`${app.key}:`)) throw new ManifestError(`requires "${r}": an app does not require its own scopes`);
  }
  m.requires = [...new Set(m.requires)].sort();
  m.usageMetrics = usageMetricsOf(m, app.key);
  return m;
}

/**
 * Stricter checks the portal does not make but the contract states (run them in the app's tests):
 * every resource's `readScope` is one of the app's own read scopes, resource types are `{app}.{name}`, events name a
 * declared resource, and action names follow `{app}.{resource}.{verb}` of a declared resource.
 */
export function lintManifest(m: Manifest): string[] {
  const problems: string[] = [];
  const read = new Set(m.scopes.filter((s) => s.access === "read").map((s) => s.name));
  const names = new Set(m.resources.map((r) => r.name));
  for (const r of m.resources) {
    if (r.type !== `${m.app}.${r.name}`) problems.push(`resource ${r.type}: type must be ${m.app}.${r.name}`);
    if (!read.has(r.readScope)) problems.push(`resource ${r.type}: readScope ${r.readScope} is not one of the app's read scopes`);
    for (const f of r.filters) if (f.repeatable && !f.maxValues) problems.push(`resource ${r.type}: repeatable filter ${f.name} needs maxValues`);
  }
  for (const e of m.events) if (!m.resources.some((r) => r.type === e.resource)) problems.push(`event ${e.type}: resource ${e.resource} is not declared`);
  for (const a of m.actions) {
    // The middle segment names the action's resource – unless the action returns another resource (`result`) or none:
    // `tableworks.field.create` returns the table, `tableworks.field.delete` returns nothing.
    const res = a.name.split(".")[1];
    const returnsOwn = a.resource !== undefined && a.resource === `${m.app}.${res}`;
    if (!res || (returnsOwn && !names.has(res))) {
      problems.push(`action ${a.name}: the middle segment must be a declared resource name`);
    }
    if (a.resource !== undefined && !m.resources.some((r) => r.type === a.resource)) problems.push(`action ${a.name}: resource ${a.resource} is not declared`);
    for (const [k, v] of [["input", a.input], ["output", a.output]] as const) {
      if (v !== undefined && Buffer.byteLength(JSON.stringify(v), "utf8") > MAX_ACTION_SCHEMA_BYTES) problems.push(`action ${a.name}: ${k} schema is larger than 64 KiB`);
    }
    problems.push(...fromHintProblems(a.input).map((p) => `action ${a.name}: ${p}`));
  }
  const declared = usageMetricsOf(m, m.app).map((x) => x.name);
  for (const u of m.usageMetrics) if (!declared.includes(u.name)) problems.push(`usage metric ${u.name}: malformed or not of app ${m.app} (the portal drops it)`);
  for (const r of m.requires) if (!isRequiresEntry(r)) problems.push(`requires ${r}: not a scope or connector wildcard`);
  for (const e of m.extensionPoints) {
    for (const k of ["definitions", "scope"] as const) {
      const t = e[k];
      if (t !== undefined && (typeof t !== "string" || !m.resources.some((r) => r.type === t))) problems.push(`extension point ${e.name}: ${k} must name a resource type of this manifest`);
    }
  }
  return problems;
}

/**
 * `x-mikroapps-keys-from` / `x-mikroapps-values-from` (§4): `property` names a sibling property of the same object
 * that carries `x-mikroapps-resource`; `path` (and the optional paths) are `a[].b` paths walking the same list.
 */
export function fromHintProblems(schema: unknown, path = "input"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((v, i) => fromHintProblems(v, `${path}[${i}]`));
  if (!schema || typeof schema !== "object") return [];
  const node = schema as Record<string, unknown>;
  const out: string[] = [];
  const props = node.properties && typeof node.properties === "object" ? (node.properties as Record<string, Record<string, unknown>>) : null;
  if (props) {
    for (const [key, prop] of Object.entries(props)) {
      for (const hint of [KEYS_FROM_HINT, VALUES_FROM_HINT]) {
        const h = prop?.[hint] as Record<string, unknown> | undefined;
        if (h === undefined) continue;
        if (!h || typeof h !== "object" || typeof h.property !== "string" || typeof h.path !== "string") {
          out.push(`${path}.${key}: ${hint} needs { property, path }`);
          continue;
        }
        const sibling = props[h.property];
        const siblingHint = sibling?.[RESOURCE_HINT] ?? (Array.isArray(sibling?.anyOf) ? (sibling!.anyOf as Array<Record<string, unknown>>).find((b) => b?.[RESOURCE_HINT])?.[RESOURCE_HINT] : undefined);
        if (!siblingHint) out.push(`${path}.${key}: ${hint}.property "${h.property}" must be a sibling property with ${RESOURCE_HINT}`);
        const lists0 = ["path", "labelPath", "schemaPath", "filterPath"].filter((k) => h[k] !== undefined).map((k) => String(h[k]));
        const PATH = /^([A-Za-z_][A-Za-z0-9_]{0,63})\[\]\.[A-Za-z_][A-Za-z0-9_]{0,63}$/;
        const lists = lists0.map((p) => PATH.exec(p)?.[1] ?? null);
        if (lists.some((l) => l === null)) out.push(`${path}.${key}: ${hint} paths must be <list>[].<field>`);
        else if (new Set(lists).size > 1) out.push(`${path}.${key}: ${hint} paths must walk the same list`);
        if (hint === VALUES_FROM_HINT && prop.type !== "string" && !(Array.isArray(prop.type) && prop.type.includes("string"))) out.push(`${path}.${key}: ${VALUES_FROM_HINT} only on a string property`);
        if (hint === KEYS_FROM_HINT && prop.type !== "object") out.push(`${path}.${key}: ${KEYS_FROM_HINT} only on an object property`);
      }
    }
  }
  for (const [k, v] of Object.entries(node)) if (k !== KEYS_FROM_HINT && k !== VALUES_FROM_HINT) out.push(...fromHintProblems(v, `${path}.${k.slice(0, 60)}`));
  return out;
}
