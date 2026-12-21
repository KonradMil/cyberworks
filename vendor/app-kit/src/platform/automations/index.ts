/**
 * The automation SERVER side shared by the apps that run the engine (Bookworks, SignWorks, FormWorks): storage over
 * the app's tables, enqueue with the events, the runner (retries, idempotency keys per step, auto-disable, expiry,
 * manual retry), schedule firing with catch-up, button presses, built-in steps (+ a registration hook), invoking own
 * and other apps' actions, the settings service with the dry run, presets / summaries, Polish messages, and the
 * `{app}.automation` / `{app}.automation_run` resources and automation actions.
 *
 *   export const automations = createAutomationHost({ app: "bookworks", appName: "Bookworks", db, tenants, rules, runs,
 *     outbox, requires, portal, environment, loadObject, invokeOwn, selectObjects, recentObjects, onRunFinished });
 *   events: createEventEmitter({ …, afterInsert: (tx, rows) => automations.enqueueEvents(tx, rows) })
 *   worker: automations.runLoop({ signal });  daily: automations.repository.deleteOldRuns()
 *
 * Apps with their own engines (KanbanWorks, TableWorks) use only policy.ts (classify, retry, keys, causation) and the
 * pure core (`@mikroapps/app-kit/automations`).
 */
import type { ActionInfo, JsonSchema } from "../../automations";
import type { AnyPgDatabase } from "../db";
import type { ActionRegistry } from "../actions";
import type { BasePrincipal } from "../principal";
import { automationActions, type AutomationActionsOptions } from "./actions";
import { createButtons, type ButtonOptions } from "./buttons";
import { ruleIdOfSubject } from "./invoke";
import { createCore, relativeFields, type AutomationHostOptions, type EmittedEvent } from "./core";
import { enqueueRuns } from "./enqueue";
import { createRepository } from "./repository";
import { automationResources, type AutomationResourceOptions } from "./resources";
import { claimDueRuns, executeRun, processDueRuns, runLoop, type RunnerOptions } from "./runner";
import { fireDueSchedules } from "./schedule";
import { createService } from "./service";
import { issueMessages, issuesSummary, runReasonText } from "./messages";

export * from "./policy";
export * from "./tables";
export * from "./builtin";
export * from "./presets";
export { catalogActions, linkableTypes, relativeFields, type AutomationEnv, type AutomationHostOptions, type EmittedEvent, type EnvContext, type EnvParts, type FinishedRun, type HostTenant, type ObjectContext, type OwnActionAnswer, type OwnActionCall, type SelectContext, type SelectionResult, type TenantsSpec } from "./core";
export { automationTextsPl, mergeAutomationTexts, failedStepError, type AutomationTexts, type AutomationTextsOverride, type IssueMessage } from "./messages";
export { AutomationError, toDefinition, AUTOMATIONS_CLEANUP_CRON, type RuleScope } from "./repository";
export { automationClientId, automationSubject, ruleIdOfSubject } from "./invoke";
export { triggerScopeOf } from "./runner";
export { SCRIPT_CAP_DEFAULTS, resetScriptCaps, scriptSaveCheck } from "./scripts";
export type { ButtonActor, ButtonOptions, OfferedButton, PressOutcome } from "./buttons";
export type { PreviewResult, SaveResult, TestResult } from "./service";
export { automationTestOutput, type AutomationActionContext, type AutomationActionsOptions } from "./actions";
export type { AutomationResourceContext, AutomationResourceOptions } from "./resources";

/**
 * The app's own actions as rule steps (from its action registry): read-effect actions and the excluded ones (e.g. the
 * building tools' scopes, `run_button`) are left out; `output` = the fields of the returned resource.
 */
export function ownActionInfos<AC>(
  registry: ActionRegistry<AC>,
  o: { appName: string; excludeScopes?: readonly string[]; exclude?: readonly string[]; resourceSchema?: (resource: string) => JsonSchema | undefined },
): ActionInfo[] {
  return registry.actions
    .filter((d) => d.effect !== "read" && !(o.excludeScopes ?? []).includes(d.scope) && !(o.exclude ?? []).includes(registry.nameOf(d)))
    .map((d) => ({
      name: registry.nameOf(d),
      app: registry.app,
      appName: o.appName,
      title: d.title,
      description: d.description,
      effect: d.effect as "write" | "irreversible",
      input: registry.inputJsonSchema(d) as JsonSchema,
      output: relativeFields(o.resourceSchema?.(d.resource)),
    }));
}

export function createAutomationHost(opts: AutomationHostOptions) {
  const h = createCore(opts);
  const repository = createRepository(h);
  const service = createService(h);
  return {
    core: h,
    texts: h.texts,
    limits: h.limits,
    repository,
    service,
    buttons: (o?: ButtonOptions) => createButtons(h, o),
    /** The rule environment of a company (own triggers / actions + catalogue + built-ins). */
    environment: (db: AnyPgDatabase, tenantId: string, parentId: string | null = null, o?: { withCatalog?: boolean }) =>
      h.tenant(db, tenantId).then((t) => (t ? h.environment(db, t, parentId, o) : null)),
    tenant: (db: AnyPgDatabase, tenantId: string) => h.tenant(db, tenantId),
    /**
     * The name of the rule an automation principal acts for (`sub` = `automation:<ruleId>`), for audit lines
     * (`createPlatformTelemetry({ automationName })`); null for other principals or a deleted rule. In-process calls
     * can also carry `OwnActionCall.ruleName` on the principal instead of looking it up.
     */
    ruleName: async (db: AnyPgDatabase, tenantId: string, subject: string): Promise<string | null> => {
      const id = ruleIdOfSubject(subject);
      if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
      return (await repository.getRule(db, { tenantId }, id))?.name ?? null;
    },
    /**
     * Hook for the event emitter's `afterInsert`: writes the runs of the events in the same transaction.
     * Rows of one tenant per call (the emitter writes one tenant at a time).
     */
    enqueueEvents: (tx: AnyPgDatabase, rows: ReadonlyArray<EmittedEvent & { tenantId: string }>) => (rows.length === 0 ? Promise.resolve(0) : enqueueRuns(h, tx, rows[0]!.tenantId, rows)),
    enqueueRuns: (tx: AnyPgDatabase, tenantId: string, events: readonly EmittedEvent[], o?: { now?: Date }) => enqueueRuns(h, tx, tenantId, events, o),
    claimDueRuns: (o?: RunnerOptions) => claimDueRuns(h, o),
    executeRun: (runId: string, tenantId: string) => executeRun(h, runId, tenantId),
    processDueRuns: (o?: RunnerOptions) => processDueRuns(h, o),
    fireDueSchedules: (o?: RunnerOptions) => fireDueSchedules(h, o),
    runLoop: (o: RunnerOptions & { signal: AbortSignal; pollMs?: number }) => runLoop(h, o),
    resources: <C, P extends BasePrincipal>(o: AutomationResourceOptions<C, P>) => automationResources(h, o),
    actions: <AC, P extends BasePrincipal>(o: AutomationActionsOptions<AC, P>) => automationActions(h, o),
    issueMessages: (issues: Parameters<typeof issueMessages>[1], env?: Parameters<typeof issueMessages>[2]) => issueMessages(h.texts, issues, env ?? null),
    issuesSummary: (issues: Parameters<typeof issuesSummary>[1], env?: Parameters<typeof issuesSummary>[2]) => issuesSummary(h.texts, issues, env ?? null),
    runReasonText: (run: { reason: string | null; error: string | null }) => runReasonText(h.texts, run, h.limits),
  };
}

export type AutomationHost = ReturnType<typeof createAutomationHost>;
