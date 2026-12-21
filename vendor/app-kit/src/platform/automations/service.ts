/**
 * Rule management for the settings screen, the API actions and the MCP gateway: every write validates the
 * definition against the company's environment first; enabling re-validates; the dry run (`preview`) renders a rule
 * against a sample without running anything – an event rule against the latest event of its trigger, a schedule
 * against its next planned firing (first selected object), a button against a recently changed object.
 */
import {
  appOfAction,
  firstFailingCondition,
  localParts,
  nextFireTime,
  previewRule,
  scheduleScope,
  triggerEvents,
  triggerSchema,
  TRIGGER_LIMITS,
  validateRule,
  type Preview,
  type RuleDefinition,
} from "../../automations";
import type { AnyPgDatabase } from "../db";
import { parseRef } from "../refs";
import type { AutomationEnv, HostCore, HostTenant } from "./core";
import { issueMessages, type IssueMessage } from "./messages";
import { AutomationError, createRepository, toDefinition, type RuleScope } from "./repository";
import type { RuleRow } from "./tables";
import { SCRIPT_ACTION, scriptIssues, scriptSaveCheck } from "./scripts";

export type SaveResult = { ok: true; rule: RuleRow } | { ok: false; issues: IssueMessage[]; error?: "limit_reached" | "not_found" | "scripts_forbidden" };

export type PreviewResult =
  | { kind: "invalid"; issues: IssueMessage[] }
  | { kind: "no_event" }
  | { kind: "no_object"; trigger: "schedule" | "button"; plannedAt: string | null; matched: number }
  | {
      kind: "ok";
      trigger: "event" | "schedule" | "button";
      event: { id: string; occurredAt: string; subject: string; url: string | null };
      matched?: number;
      preview: Preview;
    };

export interface TestResult {
  issues: IssueMessage[];
  preview: PreviewResult;
}

/** Issues about other apps while the catalogue is unreachable are not the rule's fault. */
function relevantIssues(h: HostCore, env: AutomationEnv, def: RuleDefinition | null, issues: ReturnType<typeof validateRule>["issues"]) {
  if (!env.catalogFailed || !def) return issues;
  return issues.filter((i) => i.code !== "unknown_action" || appOfAction(i.action) === h.app);
}

export function createService(h: HostCore) {
  const repo = createRepository(h);
  const env = (db: AnyPgDatabase, tenant: HostTenant, scope: RuleScope) => h.environment(db, tenant, scope.parentId ?? null);

  /**
   * `role`: the saving person's local role (script code is the owner's – `scriptEditingAllowed`); null / omitted =
   * a company-level principal, which acts as the owner (§3.9).
   */
  async function saveRule(db: AnyPgDatabase, tenant: HostTenant, scope: RuleScope, raw: unknown, opts: { id?: string; userId: string | null; now?: Date; role?: string | null }): Promise<SaveResult> {
    const e = await env(db, tenant, scope);
    const { definition, issues } = validateRule(raw, e);
    const relevant = relevantIssues(h, e, definition, issues);
    if (!definition) return { ok: false, issues: issueMessages(h.texts, relevant, e) };
    const before = opts.id ? await repo.getRule(db, scope, opts.id) : null;
    if (opts.id && !before) return { ok: false, issues: [], error: "not_found" };
    const scripts = await scriptSaveCheck(h, tenant, before ? toDefinition(before) : null, definition, opts.role ?? null);
    if (scripts.forbidden) return { ok: false, issues: scripts.issues, error: "scripts_forbidden" };
    // A script step's own issues replace the engine's generic "unknown action" for a disabled script step.
    const engine = scripts.issues.length > 0 ? relevant.filter((i) => !(i.code === "unknown_action" && i.action === SCRIPT_ACTION)) : relevant;
    if (engine.length > 0 || scripts.issues.length > 0) return { ok: false, issues: [...issueMessages(h.texts, engine, e), ...scripts.issues] };
    try {
      const clock = { timeZone: tenant.timeZone, now: opts.now ?? h.now() };
      const rule = opts.id ? await repo.updateRule(db, scope, opts.id, definition, opts.userId, clock) : await repo.insertRule(db, scope, definition, opts.userId, clock);
      return { ok: true, rule };
    } catch (err) {
      if (AutomationError.is(err)) return { ok: false, issues: [], error: err.code };
      throw err;
    }
  }

  /** Enabling re-validates: an invalid rule (deleted option, disabled app…) cannot be switched on. */
  async function enableRule(db: AnyPgDatabase, tenant: HostTenant, scope: RuleScope, id: string, enabled: boolean, userId: string | null, now?: Date): Promise<SaveResult> {
    const row = await repo.getRule(db, scope, id);
    if (!row) return { ok: false, issues: [], error: "not_found" };
    if (enabled) {
      const e = await env(db, tenant, scope);
      const { definition, issues } = validateRule({ ...toDefinition(row), enabled: true }, e);
      const relevant = relevantIssues(h, e, definition, issues);
      const scripts = scriptIssues(h, tenant, toDefinition(row));
      if (relevant.length > 0 || scripts.length > 0) return { ok: false, issues: [...issueMessages(h.texts, relevant, e), ...scripts] };
    }
    return { ok: true, rule: await repo.setRuleEnabled(db, scope, id, enabled, userId, { timeZone: tenant.timeZone, now: now ?? h.now() }) };
  }

  const loadOwn = async (db: AnyPgDatabase, tenant: HostTenant, subject: string) => {
    const ref = parseRef(subject);
    return ref && ref.app === h.app ? h.o.loadObject({ db, tenant, ruleId: "preview", ref }) : null;
  };

  async function preview(db: AnyPgDatabase, tenant: HostTenant, scope: RuleScope, raw: unknown, now: Date = h.now()): Promise<PreviewResult> {
    const e = await env(db, tenant, scope);
    const { definition, issues } = validateRule(raw, e);
    if (!definition) return { kind: "invalid", issues: issueMessages(h.texts, issues, e) };
    const opts = { timeZone: tenant.timeZone, inputSchema: (a: string) => e.actions.find((x) => x.name === a)?.input };
    const t = definition.trigger;

    if (t.kind === "schedule") {
      const planned = nextFireTime(t, now, tenant.timeZone) ?? now;
      const schedule = scheduleScope(planned, tenant.timeZone);
      let object: Record<string, unknown> | null = null;
      let matched: number | undefined;
      if (t.forEach && h.o.selectObjects) {
        const sel = await h.o.selectObjects({ db, tenant, ruleId: "preview", selection: t.forEach, context: { today: String(schedule.date), timeZone: tenant.timeZone } });
        matched = sel.objects.length;
        object = sel.objects[0] ?? null;
        if (!object) return { kind: "no_object", trigger: "schedule", plannedAt: planned.toISOString(), matched: 0 };
      }
      return {
        kind: "ok",
        trigger: "schedule",
        event: { id: "schedule", occurredAt: planned.toISOString(), subject: typeof object?.ref === "string" ? object.ref : "", url: typeof object?.url === "string" ? object.url : null },
        ...(matched !== undefined ? { matched } : {}),
        preview: previewRule(definition, { event: {}, object, schedule }, opts),
      };
    }

    if (t.kind === "button") {
      const candidates = h.o.recentObjects ? await h.o.recentObjects({ db, tenant, resource: t.resource, limit: 20 }) : [];
      const object = candidates.find((o) => firstFailingCondition(definition.conditions, { event: {}, object: o, steps: {} }) === -1) ?? candidates[0] ?? null;
      if (!object) return { kind: "no_object", trigger: "button", plannedAt: null, matched: 0 };
      const button = { pressedAt: now.toISOString(), pressedBy: { id: null, name: "—", kind: "user" } };
      return {
        kind: "ok",
        trigger: "button",
        event: { id: "button", occurredAt: now.toISOString(), subject: String(object.ref ?? ""), url: typeof object.url === "string" ? object.url : null },
        preview: previewRule(definition, { event: {}, object, button }, opts),
      };
    }

    const event = await repo.latestEvent(db, tenant.id, triggerEvents(definition), scope.parentId);
    if (!event) return { kind: "no_event" };
    const object = await loadOwn(db, tenant, event.subject);
    return {
      kind: "ok",
      trigger: "event",
      event: { id: event.id, occurredAt: event.occurredAt.toISOString(), subject: event.subject, url: typeof object?.url === "string" ? object.url : null },
      preview: previewRule(definition, { event: event.fields, object }, opts),
    };
  }

  /** Validation as for a save, then the dry run. Changes nothing. */
  async function testRule(db: AnyPgDatabase, tenant: HostTenant, scope: RuleScope, raw: unknown, now?: Date): Promise<TestResult> {
    const e = await env(db, tenant, scope);
    const { definition, issues } = validateRule(raw, e);
    const relevant = [...issueMessages(h.texts, relevantIssues(h, e, definition, issues), e), ...(definition ? scriptIssues(h, tenant, definition) : [])];
    if (!definition) return { issues: relevant, preview: { kind: "invalid", issues: relevant } };
    return { issues: relevant, preview: await preview(db, tenant, scope, raw, now) };
  }

  /** The editor's live "Pasuje teraz": objects a schedule's selection matches today, and the next firing. */
  async function countSelection(db: AnyPgDatabase, tenant: HostTenant, rawTrigger: unknown, now: Date = h.now()) {
    const parsed = triggerSchema.safeParse(rawTrigger);
    if (!parsed.success || parsed.data.kind !== "schedule") return { count: null, capped: false, nextRun: null };
    const t = parsed.data;
    const next = nextFireTime(t, now, tenant.timeZone);
    if (!t.forEach || !h.o.selectObjects) return { count: null, capped: false, nextRun: next?.toISOString() ?? null };
    const sel = await h.o.selectObjects({ db, tenant, ruleId: "count", selection: t.forEach, context: { today: localParts(now, tenant.timeZone).date, timeZone: tenant.timeZone } });
    return { count: sel.objects.length, capped: sel.objects.length > TRIGGER_LIMITS.objectsPerFiring || sel.scanCapped, nextRun: next?.toISOString() ?? null };
  }

  return { saveRule, enableRule, preview, testRule, countSelection };
}
