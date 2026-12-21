/**
 * The host of the automation engine: options an app supplies, and the shared core every part of the server side
 * (repository, enqueue, runner, schedule, buttons, service, resources, actions) works with.
 */
import { and, eq, type SQL } from "drizzle-orm";
import type { ActionInfo, FieldInfo, RuleEnv, SelectableInfo, SelectionContext, TriggerInfo, TriggerKind } from "../../automations";
import { LIMITS, schemaFields } from "../../automations";
import { column, type AnyPgDatabase, type OutboxTableSpec, type PlatformEventCausation, type TenantTableSpec } from "../db";
import type { ParsedRef } from "../refs";
import type { CatalogApp, PortalClient } from "../portal";
import { builtinSteps, type BuiltinStep } from "./builtin";
import { builtinScriptActions, type ScriptPool, type ScriptsConfig } from "../../automations/script";
import { mergeAutomationTexts, type AutomationTexts, type AutomationTextsOverride } from "./messages";
import { hasColumn, toRuleRow, toRunRow, type RuleRow, type RuleTableSpec, type RunRow, type RunTableSpec } from "./tables";

export interface HostTenant {
  id: string;
  organizationId: string;
  /** The company's zone (schedules, date formatters); the host default when the tenant table has none. */
  timeZone: string;
}

export interface TenantsSpec extends TenantTableSpec {
  /** TS key of the tenant's time zone column (`timezone` in Bookworks / FormWorks); absent = `defaultTimeZone`. */
  timeZoneKey?: string;
}

/** What the app contributes to a company's rule environment; catalogue actions and built-ins are added by the kit. */
export interface EnvParts {
  triggers: readonly TriggerInfo[];
  /** The app's own actions a rule may call (usually `ownActionInfos(...)`). */
  actions: readonly ActionInfo[];
  selectable?: readonly SelectableInfo[];
  roles?: readonly string[];
  /** Default: `["event"]`, plus `schedule` / `button` when the rules table has `nextFireAt` / `triggerKind`. */
  triggerKinds?: readonly TriggerKind[];
}

export interface AutomationEnv extends RuleEnv {
  /** The portal catalogue could not be read: other apps' actions are unknown (not: unavailable). */
  catalogFailed: boolean;
  /** API base of every app in the catalogue (= token audience). */
  apiBases: Record<string, string>;
}

export interface EnvContext {
  db: AnyPgDatabase;
  tenant: HostTenant;
  /** The rule's parent object (FormWorks' form), when rules are bound to one. */
  parentId: string | null;
}

export interface ObjectContext {
  db: AnyPgDatabase;
  tenant: HostTenant;
  ruleId: string;
  /** Always a ref of THIS app. */
  ref: ParsedRef;
}

/** One step calling one of the app's OWN actions – run it through the app's action pipeline. */
export interface OwnActionCall {
  db: AnyPgDatabase;
  tenant: HostTenant;
  ruleId: string;
  ruleName: string;
  runId: string;
  action: string;
  input: Record<string, unknown>;
  idempotencyKey: string;
  /** The run's causation: send as `Mikroapps-Causation` (`causationHeader`). */
  causation: PlatformEventCausation;
}

export interface OwnActionAnswer {
  status: number;
  body: unknown;
  replayed: boolean;
}

export interface SelectionResult {
  objects: Array<Record<string, unknown>>;
  scanned: number;
  scanCapped: boolean;
}

export interface SelectContext {
  db: AnyPgDatabase;
  tenant: HostTenant;
  ruleId: string;
  selection: { resource: string; where: readonly unknown[] };
  context: SelectionContext;
}

export interface EmittedEvent {
  id: string;
  type: string;
  occurredAt: Date;
  subject: string;
  fields: Record<string, unknown>;
  causation: PlatformEventCausation | null;
}

export interface FinishedRun {
  run: RunRow;
  rule: RuleRow | null;
  tenant: HostTenant;
  state: "succeeded" | "failed" | "skipped";
  /** The rule was disabled by this outcome (too many failures in a row). */
  disabled: boolean;
}

export type Limits = { -readonly [K in keyof typeof LIMITS]: number };

export interface AutomationHostOptions {
  /** Portal key (`bookworks`) and display name (`Bookworks`). */
  app: string;
  appName: string;
  /** The root database handle (lazy). */
  db: () => AnyPgDatabase;
  tenants: TenantsSpec;
  defaultTimeZone?: string;
  rules: RuleTableSpec;
  runs: RunTableSpec;
  /** The events outbox (the dry run reads the latest event of a trigger from it). */
  outbox?: OutboxTableSpec;
  /** Manifest `requires` – another app's action is usable only with its scope declared. */
  requires?: readonly string[];
  /** The process-wide portal client (other apps' actions, links built-ins, catalogue); null = not configured. */
  portal?: () => PortalClient | null;
  environment(ctx: EnvContext): Promise<EnvParts>;
  /** The trigger's object as the platform API returns it at company level; null = gone. */
  loadObject(ctx: ObjectContext): Promise<Record<string, unknown> | null>;
  invokeOwn(call: OwnActionCall): Promise<OwnActionAnswer>;
  /** Schedule `forEach` selections; absent = schedules without `forEach` only. */
  selectObjects?(ctx: SelectContext): Promise<SelectionResult>;
  /** Most recently changed objects of an own resource (button dry run); newest first. */
  recentObjects?(ctx: { db: AnyPgDatabase; tenant: HostTenant; resource: string; limit: number }): Promise<Array<Record<string, unknown>>>;
  /** Rules bound to a parent (FormWorks): the parent of an event, null = no rule runs for it. */
  parentOfEvent?(event: EmittedEvent): string | null;
  /** Rules bound to a parent: which of the parents still exist (rules of a deleted form do not run). */
  liveParents?(db: AnyPgDatabase, tenantId: string, parentIds: readonly string[]): Promise<ReadonlySet<string>>;
  builtinSteps?: readonly BuiltinStep[];
  /** Every final outcome (succeeded / failed / skipped by the runner), in the settling transaction – usage, audit. */
  onRunFinished?(db: AnyPgDatabase, run: FinishedRun): Promise<void>;
  /**
   * The script step's switch per company, read on EVERY use (a kill switch): null / disabled = not offered, refused
   * at save, fails at run. Typically `() => ({ enabled: () => env.SCRIPTS_ENABLED === "1", limits })`.
   */
  scripts?(tenant: HostTenant): ScriptsConfig | null;
  /** The sandbox pool (tests); default: the process-wide one. */
  scriptPool?: ScriptPool;
  /** Per-company caps of script invocations (per process); see scripts.ts. */
  scriptLimits?: { perTenantConcurrent?: number; perTenantHourly?: number };
  /** Usage counter (`createUsageCounter(...)`): `{app}.automation_runs`, `{app}.script_runs`. Never throws into a run. */
  usage?: { count(db: AnyPgDatabase, tenantId: string, metric: string, n?: number): Promise<unknown> };
  /** FormWorks: strip rendered step inputs this many days after the run (and at once for a deleted subject). */
  redactInputsAfterDays?: number;
  texts?: AutomationTextsOverride;
  limits?: Partial<Limits>;
  objectsPerFiring?: number;
  /** Display of instants in log details (default: `dd.mm.rrrr, gg:mm` in the zone). */
  formatDateTime?(d: Date, timeZone: string): string;
  now?: () => Date;
  log?: { warn(msg: string): void; error(msg: string): void };
}

export interface HostCore {
  o: AutomationHostOptions;
  app: string;
  texts: AutomationTexts;
  limits: Limits;
  now(): Date;
  log: { warn(msg: string): void; error(msg: string): void };
  db(): AnyPgDatabase;
  rules: RuleTableSpec;
  runs: RunTableSpec;
  rc(key: string): ReturnType<typeof column>;
  uc(key: string): ReturnType<typeof column>;
  /** Rules table has triggerKind / nextFireAt (schedule and button triggers). */
  hasSchedule: boolean;
  hasTriggerKey: boolean;
  hasRedactedAt: boolean;
  /** Tenant condition on the rules / runs table. */
  ruleScope(tenantId: string, parentId?: string | null): SQL;
  runScope(tenantId: string): SQL;
  toRule(raw: unknown): RuleRow;
  toRun(raw: unknown): RunRow;
  tenant(db: AnyPgDatabase, tenantId: string): Promise<(HostTenant & { operational: boolean }) | null>;
  environment(db: AnyPgDatabase, tenant: HostTenant, parentId: string | null, opts?: { withCatalog?: boolean }): Promise<AutomationEnv>;
  steps(): BuiltinStep[];
  formatDateTime(d: Date, timeZone: string): string;
}

const defaultFormat = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("pl-PL", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);

/** Other apps' actions of the catalogue (the app's own entry is skipped – its registry is the source). */
export function catalogActions(apps: readonly CatalogApp[], opts: { ownApp: string; requires: readonly string[] }): ActionInfo[] {
  const out: ActionInfo[] = [];
  for (const app of apps) {
    if (app.app === opts.ownApp) continue;
    for (const a of app.actions ?? []) {
      if (typeof a.name !== "string" || !a.name.startsWith(`${app.app}.`) || a.effect === "read") continue;
      const resource = a.resource ? app.resources.find((r) => r.type === a.resource) : undefined;
      out.push({
        name: a.name,
        app: app.app,
        appName: app.name,
        title: a.title ?? a.name,
        ...(a.description ? { description: a.description } : {}),
        effect: a.effect === "irreversible" ? "irreversible" : "write",
        input: (a.input ?? { type: "object" }) as ActionInfo["input"],
        output: relativeFields(resource?.schema as ActionInfo["input"] | undefined),
        ...(!a.scope || !opts.requires.includes(a.scope) ? { unavailable: "scope_not_required" as const } : {}),
      });
    }
  }
  return out;
}


/** Fields of an object schema relative to the object (`id`, `title`) – a step's `output`. */
export function relativeFields(schema: ActionInfo["input"] | undefined): FieldInfo[] | null {
  if (!schema) return null;
  return schemaFields(schema, "out").map((f) => ({ ...f, path: f.path.slice("out.".length) }));
}

/** Other apps' resource types an object of this app can be linked with (the find step's type picker). */
export const linkableTypes = (apps: readonly CatalogApp[], ownApp: string) => apps.filter((a) => a.app !== ownApp).flatMap((a) => a.resources.map((r) => r.type));

export function createCore(o: AutomationHostOptions): HostCore {
  const rules = o.rules;
  const runs = o.runs;
  const rc = (k: string) => column(rules.table, k);
  const uc = (k: string) => column(runs.table, k);
  const hasSchedule = hasColumn(rules.table, "nextFireAt") && hasColumn(rules.table, "triggerKind");
  const texts = mergeAutomationTexts(o.appName, o.texts);
  const limits: Limits = { ...LIMITS, ...o.limits };
  const tc = (k: string) => column(o.tenants.table, k);

  const core: HostCore = {
    o,
    app: o.app,
    texts,
    limits,
    now: () => o.now?.() ?? new Date(),
    log: o.log ?? { warn: (m) => console.warn(m), error: (m) => console.error(m) },
    db: o.db,
    rules,
    runs,
    rc,
    uc,
    hasSchedule,
    hasTriggerKey: hasColumn(runs.table, "triggerKey"),
    hasRedactedAt: hasColumn(runs.table, "redactedAt"),
    ruleScope: (tenantId, parentId) =>
      and(eq(rc(rules.tenantKey), tenantId), parentId !== undefined && parentId !== null && rules.parentKey ? eq(rc(rules.parentKey), parentId) : undefined)!,
    runScope: (tenantId) => eq(uc(runs.tenantKey), tenantId),
    toRule: (raw) => toRuleRow(rules, raw as Record<string, unknown>),
    toRun: (raw) => toRunRow(runs, raw as Record<string, unknown>),
    async tenant(db, tenantId) {
      const sel: Record<string, ReturnType<typeof column>> = { id: tc(o.tenants.idKey), organizationId: tc(o.tenants.organizationIdKey) };
      if (o.tenants.timeZoneKey) sel.timeZone = tc(o.tenants.timeZoneKey);
      const [all] = (await db.select(sel).from(o.tenants.table).where(eq(tc(o.tenants.idKey), tenantId)).limit(1)) as Array<Record<string, string>>;
      if (!all) return null;
      const [op] = await db.select({ id: tc(o.tenants.idKey) }).from(o.tenants.table).where(and(eq(tc(o.tenants.idKey), tenantId), o.tenants.operational())).limit(1);
      return { id: all.id!, organizationId: all.organizationId!, timeZone: all.timeZone || o.defaultTimeZone || "Europe/Warsaw", operational: !!op };
    },
    async environment(db, tenant, parentId, opts = {}) {
      const parts = await o.environment({ db, tenant, parentId });
      let apps: CatalogApp[] = [];
      let failed = false;
      if (opts.withCatalog !== false) {
        const portal = o.portal?.() ?? null;
        if (!portal) failed = true;
        else {
          try {
            apps = await portal.getCatalog(tenant.organizationId);
          } catch (e) {
            core.log.warn(`[automations] catalogue unavailable for ${tenant.organizationId}: ${e instanceof Error ? e.message : String(e)}`);
            failed = true;
          }
        }
      }
      const kinds: TriggerKind[] = ["event", ...(hasSchedule ? (["schedule", "button"] as const) : [])];
      let scripts: ScriptsConfig | null = null;
      try {
        scripts = o.scripts?.(tenant) ?? null;
      } catch {
        scripts = null;
      }
      const builtins = [
        ...core.steps().map((s) => s.info({ texts, linkTypes: linkableTypes(apps, o.app) })),
        ...builtinScriptActions(scripts),
      ];
      return {
        triggers: parts.triggers,
        actions: [...parts.actions, ...catalogActions(apps, { ownApp: o.app, requires: o.requires ?? [] }), ...builtins],
        triggerKinds: parts.triggerKinds ?? kinds,
        ...(parts.selectable ? { selectable: parts.selectable } : {}),
        ...(parts.roles ? { roles: parts.roles } : {}),
        catalogFailed: failed,
        apiBases: Object.fromEntries(apps.map((a) => [a.app, a.apiBase.replace(/\/+$/, "")])),
      };
    },
    steps: () => builtinSteps(o.builtinSteps),
    formatDateTime: o.formatDateTime ?? defaultFormat,
  };
  return core;
}

/** Selects rules of one tenant (optionally one parent) – rows normalised. */
export async function selectRules(h: HostCore, db: AnyPgDatabase, tenantId: string, where?: SQL, parentId?: string | null): Promise<RuleRow[]> {
  const rows = await db.select().from(h.rules.table).where(and(h.ruleScope(tenantId, parentId), where));
  return rows.map(h.toRule);
}

export async function selectRuns(h: HostCore, db: AnyPgDatabase, tenantId: string, where?: SQL): Promise<RunRow[]> {
  const rows = await db.select().from(h.runs.table).where(and(h.runScope(tenantId), where));
  return rows.map(h.toRun);
}
