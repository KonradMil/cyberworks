/**
 * `{app}.automation` (rules) and `{app}.automation_run` (their run log) as platform resources (contract §3.8, §3.9).
 * The portal's cross-app overview reads exactly `name`, `enabled`, `triggerSummary`, `lastRun`, `nextRun` and `url`
 * (the rule's editor) – kept stable here; the other fields are the shared definition, run log and links.
 *
 * Who reads: the app's `canRead(principal)` (Bookworks: the company owner or a company-level principal – the settings
 * screen's rule). Rendered step inputs may hold personal data: they are included only when `withInputs(principal)`
 * (Bookworks: `bookworks:customers:read`; FormWorks: `formworks:responses:read`) – the §3.1 omission rule.
 */
import { and, asc, desc, eq, gte, ilike, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ruleDefinitionSchema, type StepRecord } from "../../automations";
import type { AnyPgDatabase } from "../db";
import { keysetConditions, keysetOrder, updatedAtText, type FilterDef, type ListQuery } from "../listing";
import type { BasePrincipal } from "../principal";
import { formatRef, typeOf } from "../refs";
import { automationOverview, automationOverviewSchema, booleanParam, escapeLike, objectEnvelope, objectEnvelopeSchema, refSchema, type ResourceDef, type Summary } from "../resources";
import type { HostCore } from "./core";
import { runReasonText } from "./messages";
import { ruleSummary, type TriggerPreset } from "./presets";
import { toDefinition } from "./repository";
import type { RuleRow, RunRow } from "./tables";

export interface AutomationResourceContext<P extends BasePrincipal> {
  principal: P;
  db: AnyPgDatabase;
  appUrl: string;
  timeZone: string;
}

export interface AutomationResourceOptions<C, P extends BasePrincipal> {
  /** The resource context → what the resources need. */
  access(ctx: C): AutomationResourceContext<P>;
  readScope: string;
  canRead(principal: P): boolean;
  /** Include rendered step inputs (personal data) – default: never. */
  withInputs?(principal: P): boolean;
  /** Panel paths: the rule's editor and its run log. */
  rulePath(id: string): string;
  runsPath(ruleId: string): string;
  /** Polish titles of the event types (trigger summaries). */
  eventTitle(type: string): string;
  presets?: readonly TriggerPreset[];
  titles?: { automation?: string; automationRun?: string; enabled?: string; disabled?: string; outcomes?: Record<string, string> };
  /** FormWorks: rules of one parent – the list filter name (`formId`) and the object field it fills. */
  parentFilter?: { name: string; description: string };
}

const OUTCOMES = ["pending", "running", "succeeded", "failed", "skipped"] as const;

export function automationResources<C, P extends BasePrincipal>(h: HostCore, o: AutomationResourceOptions<C, P>): { automation: ResourceDef<C>; automationRun: ResourceDef<C> } {
  const app = h.app;
  const RULE = "automation";
  const RUN = "automation_run";
  const r = h.rc;
  const x = h.uc;
  const rk = { updatedAt: r("updatedAt"), id: r("id") };
  const titles = { automation: "Automatyzacja", automationRun: "Uruchomienie automatyzacji", enabled: "Włączona", disabled: "Wyłączona", ...o.titles };
  const outcomes = { pending: "Czeka", running: "W toku", succeeded: "Wykonana", failed: "Błąd", skipped: "Pominięta", ...o.titles?.outcomes };
  const pk = h.rules.parentKey;
  const summaryOf = (row: RuleRow) => ruleSummary(h.texts, toDefinition(row), o.eventTitle, o.presets);

  const ruleSchema = z.object({
    ...objectEnvelopeSchema(app, RULE),
    ...automationOverviewSchema(),
    triggerEvents: z.array(z.string()),
    disabledReason: z.string().nullable(),
    triggerKind: z.enum(["event", "schedule", "button"]),
    revision: z.int(),
    ...(o.parentFilter ? { [o.parentFilter.name]: z.uuid() } : {}),
    definition: ruleDefinitionSchema,
    runsUrl: z.url(),
  });

  /**
   * Rules with a run in progress (§3.8 `lastRun.outcome: "running"`): rule id → the latest start. The rule row only
   * records finished runs (`lastRunAt` / `lastRunState`), so the run log is asked.
   */
  async function runningSince(c: AutomationResourceContext<P>, ruleIds: readonly string[]): Promise<Map<string, Date>> {
    if (ruleIds.length === 0) return new Map();
    const rows = await c.db
      .select({ ruleId: x("ruleId"), at: sql<string>`max(coalesce(${x("startedAt")}, ${x("createdAt")}))::text` })
      .from(h.runs.table)
      .where(and(h.runScope(c.principal.tenantId), eq(x("state"), "running"), inArray(x("ruleId"), [...ruleIds])))
      .groupBy(x("ruleId"));
    return new Map(rows.map((y) => [y.ruleId as string, new Date(y.at)]));
  }

  const ruleObject = (c: AutomationResourceContext<P>, row: RuleRow, running?: Date) => ({
    ...objectEnvelope(app, c.appUrl, RULE, o.rulePath(row.id), row),
    ...automationOverview({
      name: row.name,
      enabled: row.enabled,
      triggerSummary: summaryOf(row),
      lastRunAt: running ?? row.lastRunAt,
      lastOutcome: running ? "running" : row.lastRunState,
      nextRunAt: row.enabled ? row.nextFireAt : null,
      scheduled: true,
    }),
    triggerEvents: row.triggerEvents,
    disabledReason: row.disabledReason,
    triggerKind: (row.triggerKind ?? "event") as "event" | "schedule" | "button",
    revision: row.revision,
    ...(o.parentFilter ? { [o.parentFilter.name]: row.parentId } : {}),
    definition: toDefinition(row),
    runsUrl: `${c.appUrl}${o.runsPath(row.id)}`,
  });

  const ruleSummaryOf = (c: AutomationResourceContext<P>, row: RuleRow): Summary => ({
    ref: formatRef(app, RULE, row.id),
    type: typeOf(app, RULE),
    title: row.name,
    subtitle: summaryOf(row),
    status: row.enabled ? titles.enabled : titles.disabled,
    url: `${c.appUrl}${o.rulePath(row.id)}`,
    updatedAt: row.updatedAt.toISOString(),
  });

  async function selectRules(c: AutomationResourceContext<P>, conds: SQL[], order: SQL[], limit: number) {
    const rows = await c.db
      .select({ row: h.rules.table, u: updatedAtText(rk) })
      .from(h.rules.table)
      .where(and(h.ruleScope(c.principal.tenantId), ...conds))
      .orderBy(...order)
      .limit(limit);
    return rows.map((x) => ({ row: h.toRule(x.row), u: x.u as string }));
  }

  const ruleFilters: FilterDef[] = [
    { name: "enabled", description: "true = włączone, false = wyłączone", schema: booleanParam },
    ...(o.parentFilter && pk ? [{ name: o.parentFilter.name, description: o.parentFilter.description, schema: z.uuid() }] : []),
  ];

  const automation: ResourceDef<C> = {
    name: RULE,
    collection: "automations",
    title: titles.automation,
    readScope: o.readScope,
    personalData: false,
    filters: ruleFilters,
    schema: ruleSchema,
    async list(ctx, q) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return [];
      const conds = keysetConditions(rk, q);
      if (q.filters.enabled) conds.push(eq(r("enabled"), q.filters.enabled === "true"));
      if (o.parentFilter && pk && q.filters[o.parentFilter.name]) conds.push(eq(r(pk), q.filters[o.parentFilter.name]!));
      const rows = await selectRules(c, conds, keysetOrder(rk), q.limit);
      const running = await runningSince(c, rows.map((y) => y.row.id));
      return rows.map((y) => ({ data: ruleObject(c, y.row, running.get(y.row.id)), key: { u: y.u, i: y.row.id } }));
    },
    async get(ctx, id) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return null;
      const [y] = await selectRules(c, [eq(r("id"), id)], [], 1);
      return y ? ruleObject(c, y.row, (await runningSince(c, [y.row.id])).get(y.row.id)) : null;
    },
    async summaries(ctx, ids) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return new Map();
      const rows = await selectRules(c, [inArray(r("id"), ids)], [], ids.length);
      return new Map(rows.map((x) => [x.row.id, ruleSummaryOf(c, x.row)]));
    },
    async search(ctx, q, limit) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return [];
      const rows = await selectRules(c, [ilike(r("name"), `%${escapeLike(q.trim())}%`)], [asc(r("name")), asc(r("id"))], limit);
      return rows.map((x) => ruleSummaryOf(c, x.row));
    },
  };

  // --- runs ---------------------------------------------------------------------------------------------------------

  const stepSchema = z.object({
    index: z.int(),
    id: z.string(),
    action: z.string(),
    status: z.enum(["succeeded", "failed", "not_run"]),
    httpStatus: z.int().nullable().optional(),
    replayed: z.boolean().optional(),
    error: z.string().optional(),
    message: z.string().optional(),
    userMessage: z.string().optional(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    missing: z.array(z.string()).optional(),
    output: z.record(z.string(), z.unknown()).nullable().optional(),
    durationMs: z.int().optional(),
    /** Lines a script step logged (`ctx.log`). */
    logs: z.array(z.string()).optional(),
    input: z.unknown().optional(),
  });

  const runSchema = z.object({
    ...objectEnvelopeSchema(app, RUN),
    automation: refSchema({ name: z.string() }),
    ruleRevision: z.int(),
    state: z.enum(OUTCOMES),
    reason: z.string().nullable(),
    userMessage: z.string().nullable(),
    event: z.object({ id: z.string(), type: z.string(), occurredAt: z.string(), subject: z.string(), fields: z.record(z.string(), z.unknown()) }),
    attempts: z.int(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    durationMs: z.int().nullable(),
    steps: z.array(stepSchema),
  });

  /** Runs have no `updated_at`: their last change is the latest of enqueue, start and finish. */
  const runUpdatedAt = sql<Date>`greatest(${x("createdAt")}, ${x("startedAt")}, ${x("finishedAt")})`;
  const runKeyset = (q: ListQuery): SQL[] => {
    const conds: SQL[] = [];
    if (q.updatedSince) conds.push(gte(runUpdatedAt, q.updatedSince));
    if (q.after) conds.push(sql`(${runUpdatedAt}, ${x("id")}) > (${q.after.u}::timestamptz, ${q.after.i}::uuid)`);
    return conds;
  };
  const lastChange = (run: RunRow) => new Date(Math.max(...[run.createdAt, run.startedAt, run.finishedAt].filter((d): d is Date => !!d).map((d) => d.getTime())));
  const iso = (d: Date | null) => d?.toISOString() ?? null;

  async function selectRuns(c: AutomationResourceContext<P>, conds: SQL[], order: SQL[], limit: number) {
    const rows = await c.db
      .select({ run: h.runs.table, ruleName: r("name"), u: sql<string>`${runUpdatedAt}::text` })
      .from(h.runs.table)
      .innerJoin(h.rules.table, and(eq(r(h.rules.tenantKey), x(h.runs.tenantKey)), eq(r("id"), x("ruleId"))))
      .where(and(h.runScope(c.principal.tenantId), ...conds))
      .orderBy(...order)
      .limit(limit);
    return rows.map((y) => ({ run: h.toRun(y.run), ruleName: y.ruleName as unknown as string, u: y.u }));
  }

  const runObject = (c: AutomationResourceContext<P>, run: RunRow, ruleName: string) => {
    const withInput = o.withInputs?.(c.principal) ?? false;
    return {
      ...objectEnvelope(app, c.appUrl, RUN, o.runsPath(run.ruleId), { id: run.id, createdAt: run.createdAt, updatedAt: lastChange(run) }),
      automation: { ref: formatRef(app, RULE, run.ruleId), id: run.ruleId, name: ruleName },
      ruleRevision: run.ruleRevision,
      state: run.state,
      reason: run.reason,
      userMessage: runReasonText(h.texts, run, h.limits),
      event: { ...run.event, fields: run.event.fields ?? {} },
      attempts: run.attempts,
      startedAt: iso(run.startedAt),
      finishedAt: iso(run.finishedAt),
      durationMs: run.durationMs,
      steps: ((run.steps ?? []) as StepRecord[]).map(({ input, ...rest }) => (withInput && input !== undefined ? { ...rest, input } : rest)),
    };
  };

  const automationRun: ResourceDef<C> = {
    name: RUN,
    collection: "automation_runs",
    title: titles.automationRun,
    readScope: o.readScope,
    personalData: false,
    filters: [
      { name: "automationId", description: "Uruchomienia jednej reguły", schema: z.uuid() },
      { name: "state", description: "Stan uruchomienia", schema: z.enum(OUTCOMES) },
    ],
    schema: runSchema,
    async list(ctx, q) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return [];
      const conds = runKeyset(q);
      if (q.filters.automationId) conds.push(eq(x("ruleId"), q.filters.automationId));
      if (q.filters.state) conds.push(eq(x("state"), q.filters.state));
      const rows = await selectRuns(c, conds, [asc(runUpdatedAt), asc(x("id"))], q.limit);
      return rows.map((y) => ({ data: runObject(c, y.run, y.ruleName), key: { u: y.u, i: y.run.id } }));
    },
    async get(ctx, id) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return null;
      const [y] = await selectRuns(c, [eq(x("id"), id)], [], 1);
      return y ? runObject(c, y.run, y.ruleName) : null;
    },
    async summaries(ctx, ids) {
      const c = o.access(ctx);
      if (!o.canRead(c.principal)) return new Map();
      const rows = await selectRuns(c, [inArray(x("id"), ids)], [desc(x("createdAt"))], ids.length);
      return new Map(
        rows.map((y) => [
          y.run.id,
          {
            ref: formatRef(app, RUN, y.run.id),
            type: typeOf(app, RUN),
            title: y.ruleName,
            subtitle: h.formatDateTime(y.run.createdAt, c.timeZone),
            status: outcomes[y.run.state] ?? y.run.state,
            url: `${c.appUrl}${o.runsPath(y.run.ruleId)}`,
            updatedAt: lastChange(y.run).toISOString(),
          } satisfies Summary,
        ]),
      );
    },
  };

  return { automation, automationRun };
}
