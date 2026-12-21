/**
 * Invoking one step's action for a run:
 *
 * - built-in steps (`mikroapps.*`) – builtin.ts and the registered ones;
 * - the app's OWN actions – the app's `invokeOwn` (its action pipeline: scope, idempotency, validation, savepoint,
 *   events) with a company-level principal attributed to the rule (`automationClientId(app)`, `automationSubject`);
 * - other apps' actions – the portal client's `callAction` with the target's `apiBase` from the catalogue.
 *
 * Every call carries the step's deterministic idempotency key and the run's causation; answers are classified by
 * policy.ts (`classify`).
 */
import type { InvokeResult } from "../../automations";
import { appOfAction } from "../../automations";
import { PlatformCallError } from "../portal";
import type { HostCore, HostTenant } from "./core";
import { classify } from "./policy";
import { invokeScript, SCRIPT_ACTION } from "./scripts";
import type { PlatformEventCausation } from "../db";

/** OAuth-like client id of automation calls to the app's own actions (idempotency scope, audit `via: automation`). */
export const automationClientId = (app: string) => `${app}:automations`;
export const automationSubject = (ruleId: string) => `automation:${ruleId}`;
/** The rule id of an automation principal's `sub` (`automation:<ruleId>`), else null. */
export const ruleIdOfSubject = (sub: string): string | null => (sub.startsWith("automation:") ? sub.slice("automation:".length) || null : null);

export interface InvokeContext {
  tenant: HostTenant;
  ruleId: string;
  ruleName: string;
  runId: string;
  causation: PlatformEventCausation;
  idempotencyKey: string;
  /** API base of the target app (from the catalogue). */
  apiBase?: string;
  /** Script steps: the source as saved (unrendered). */
  declaredSource?: string;
  /** Script steps: their captured log lines and whether the hourly cap stopped the run. */
  onScript?(o: { logs: string[]; rateLimited: boolean }): void;
}

async function invokeOther(h: HostCore, app: string, action: string, input: Record<string, unknown>, ctx: InvokeContext): Promise<InvokeResult> {
  const m = h.texts.runErrors;
  const portal = h.o.portal?.() ?? null;
  if (!portal) return { ok: false, retryable: false, status: null, error: "not_configured", message: m.notConfigured };
  if (!ctx.apiBase) return { ok: false, retryable: false, status: null, error: "app_not_enabled", message: m.appNotEnabled(action) };
  try {
    const r = await portal.callAction(app, action, input, {
      organizationId: ctx.tenant.organizationId,
      apiBase: ctx.apiBase,
      idempotencyKey: ctx.idempotencyKey,
      // callAction sends `causedBy.depth + 1`; the run's causation already is the trigger's depth + 1.
      causedBy: { root: ctx.causation.root, depth: ctx.causation.depth - 1 },
    });
    return classify(r.status, r.body, r.replayed);
  } catch (e) {
    if (!PlatformCallError.is(e)) throw e;
    switch (e.code) {
      case "transport":
        return { ok: false, retryable: true, status: null, error: "transport", message: m.transport(app) };
      case "token_failed": {
        // `token endpoint: 400 invalid_target` = the app is not enabled (final); anything else = portal trouble.
        const refused = /token endpoint: 4\d\d/.test(e.message);
        return { ok: false, retryable: !refused, status: null, error: "token_failed", message: refused ? m.tokenRefused(app) : m.transport("mikroapps") };
      }
      case "causation_too_deep":
        return { ok: false, retryable: false, status: null, error: "loop_guard", message: m.loop };
      case "app_unavailable":
        return { ok: false, retryable: false, status: null, error: "app_not_enabled", message: m.appNotEnabled(action) };
      default:
        return { ok: false, retryable: false, status: null, error: e.code, message: m.notConfigured };
    }
  }
}

export async function invokeStep(h: HostCore, action: string, input: Record<string, unknown>, ctx: InvokeContext): Promise<InvokeResult> {
  if (action === SCRIPT_ACTION) {
    const o = await invokeScript(h, { tenant: ctx.tenant, input, declaredSource: ctx.declaredSource, now: h.now() });
    ctx.onScript?.({ logs: o.logs, rateLimited: o.rateLimited });
    return o.result;
  }
  const builtin = h.steps().find((s) => s.name === action);
  if (builtin) {
    return builtin.invoke(input, {
      organizationId: ctx.tenant.organizationId,
      tenantId: ctx.tenant.id,
      ruleId: ctx.ruleId,
      runId: ctx.runId,
      idempotencyKey: ctx.idempotencyKey,
      portal: h.o.portal?.() ?? null,
      texts: h.texts,
      timeZone: ctx.tenant.timeZone,
    });
  }
  const app = appOfAction(action);
  if (app !== h.app) return invokeOther(h, app, action, input, ctx);
  const answer = await h.o.invokeOwn({
    db: h.db(),
    tenant: ctx.tenant,
    ruleId: ctx.ruleId,
    ruleName: ctx.ruleName,
    runId: ctx.runId,
    action,
    input,
    idempotencyKey: ctx.idempotencyKey,
    causation: ctx.causation,
  });
  return classify(answer.status, answer.body, answer.replayed);
}
