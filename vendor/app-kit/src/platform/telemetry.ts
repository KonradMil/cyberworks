/**
 * The automatic usage and audit hooks where the kit already sits (integration guide §16–17):
 *
 *   const telemetry = createPlatformTelemetry({ app: "bookworks", usage: counter, audit: recorder });
 *   createPlatformApi({ …, onRequest: telemetry.onRequest, onActionSucceeded: telemetry.onActionSucceeded });
 *   createAutomationHost({ …, usage: counter });   // the host counts `{app}.automation_runs` and `{app}.script_runs`
 *
 * - every platform API request (list, get, resolve, search, action) counts `{app}.api_requests`;
 * - every successful write / irreversible action records one audit entry: the action name, the changed object's ref,
 *   the actor from the principal (`via` = `mcp` for a gateway client – `mcp_…` or an https URL – `automation` for the
 *   app's own rules, else `api`) and the causation root; inside the request transaction, so it commits with the change;
 *
 * Counters and recorders are fail-safe (they never throw into the business transaction).
 */
import type { AnyPgDatabase } from "./db";
import type { ActionSucceeded } from "./actions/execute";
import type { BasePrincipal } from "./principal";
import { auditEntryForAction, type AuditEntryInput } from "./audit/index";

export interface UsageCounterLike {
  count(tx: AnyPgDatabase, tenantId: string, metric: string, n?: number): Promise<unknown>;
}

export interface AuditRecorderLike {
  record(tx: AnyPgDatabase, tenantId: string, entry: AuditEntryInput): Promise<unknown>;
}

export interface PlatformTelemetryOptions {
  app: string;
  usage?: UsageCounterLike | null;
  audit?: AuditRecorderLike | null;
  /** The `client_id` of the app's own automation principal (default `{app}:automations`). */
  automationClientId?: string;
  /**
   * Polish one-line summary of an audit entry (default: the action's title). Receives the validated input, so it can
   * say something useful ("Automatyzacja „Przegląd" zmieniona"); return null / undefined for the default.
   */
  summary?(info: { name: string; title: string; subjectRef: string | null; input: unknown; principal: BasePrincipal }): string | null | undefined;
  /**
   * The display name of the rule an automation principal acts for (default: `Automatyzacja <rule id>`). Typically the
   * name the app put on the principal in `invokeOwn` (`call.ruleName`), or `host.ruleName(db, tenantId, sub)`.
   */
  automationName?(principal: BasePrincipal, db: AnyPgDatabase): string | null | undefined | Promise<string | null | undefined>;
}

export const metricNames = (app: string) => ({
  apiRequests: `${app}.api_requests`,
  automationRuns: `${app}.automation_runs`,
  scriptRuns: `${app}.script_runs`,
});

export function createPlatformTelemetry(opts: PlatformTelemetryOptions) {
  const m = metricNames(opts.app);
  const automationClient = opts.automationClientId ?? `${opts.app}:automations`;

  return {
    metrics: m,

    async onRequest(info: { principal: BasePrincipal; db: AnyPgDatabase }): Promise<void> {
      await opts.usage?.count(info.db, info.principal.tenantId, m.apiRequests, 1);
    },

    async onActionSucceeded<P extends BasePrincipal, AC>(info: ActionSucceeded<P, AC>): Promise<void> {
      if (!opts.audit) return;
      const p = info.principal;
      const byRule = p.clientId === automationClient;
      const ruleName = byRule ? ((await opts.automationName?.(p, info.tx)) ?? `Automatyzacja ${p.subject.replace(/^automation:/, "")}`.trim()) : "";
      const summary = opts.summary?.({ name: info.name, title: info.def.title, subjectRef: info.subjectRef, input: info.input, principal: p }) ?? info.def.title;
      const entry = auditEntryForAction({
        action: info.name,
        subjectRef: info.subjectRef,
        principal: p,
        summary,
        at: info.now,
        causationRoot: info.causation?.root ?? null,
        ...(byRule ? { automation: { name: ruleName } } : {}),
      });
      await opts.audit.record(info.tx, p.tenantId, entry);
    },

  };
}
