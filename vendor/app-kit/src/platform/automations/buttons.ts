/**
 * Button triggers: rules a person starts by hand on one object (or an API client through `{app}.automation.run_button`).
 *
 * Who may press: a person whose role is in the rule's `roles` (and who may see the object – the app's
 * `objectVisible`), a company-level principal (role null), never an automation run (a press starts a new chain; a
 * rule pressing buttons could loop). The rule's conditions (on the object) must hold.
 *
 * A press writes ONE run attributed to the person (`event.fields.pressedBy`), idempotent per press id (`button:<press
 * id>`, needs `triggerKey`); its causation is a new chain rooted at the run, or the press's own chain one deeper.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { firstFailingCondition, type ButtonTrigger, type RuleDefinition, type StepRecord } from "../../automations";
import type { AnyPgDatabase, PlatformEventCausation } from "../db";
import { formatRef } from "../refs";
import type { HostCore, HostTenant } from "./core";
import { overHourlyLimit } from "./enqueue";
import { automationClientId } from "./invoke";
import { runReasonText } from "./messages";
import { BUTTON_RUN, LOOP_GUARD_DEPTH, ownRunCausation } from "./policy";
import { toDefinition } from "./repository";
import type { RuleRow } from "./tables";

export interface ButtonActor {
  /** Panel role of a person; null = company-level (API key, another app). */
  role: string | null;
  userId: string | null;
  /** Shown in the run log ("Uruchomił(a): …"). */
  name: string;
  kind: "user" | "service" | "app";
  /** OAuth client of an API call (automation runs are refused). */
  clientId?: string;
}

export interface ButtonOptions {
  /** The app's object rule beyond roles (an employee only on their own bookings); default: visible. */
  objectVisible?(actor: ButtonActor, type: string, object: Record<string, unknown>): boolean;
}

export interface OfferedButton {
  ruleId: string;
  label: string;
  confirm: string | null;
}

export type PressOutcome = { ok: true; runId: string; replayed: boolean } | { ok: false; code: "not_found" | "forbidden" | "conditions" | "rate_limited" | "loop_guard" };

const conditionsHold = (def: RuleDefinition, object: Record<string, unknown>) => firstFailingCondition(def.conditions, { event: {}, object, steps: {} }) === -1;

export function createButtons(h: HostCore, opts: ButtonOptions = {}) {
  const roleAllowed = (t: ButtonTrigger, a: ButtonActor) => a.clientId !== automationClientId(h.app) && (a.role === null || t.roles.includes(a.role));
  const visible = (a: ButtonActor, type: string, o: Record<string, unknown>) => opts.objectVisible?.(a, type, o) ?? true;

  async function loadObject(db: AnyPgDatabase, tenant: HostTenant, ruleId: string, type: string, id: string) {
    const [app, name] = type.split(".") as [string, string];
    if (app !== h.app || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
    return h.o.loadObject({ db, tenant, ruleId, ref: { app, name, id } });
  }

  async function buttonRules(db: AnyPgDatabase, tenantId: string): Promise<Array<{ row: RuleRow; def: RuleDefinition; t: ButtonTrigger }>> {
    if (!h.hasSchedule) return [];
    const rows = (await db
      .select()
      .from(h.rules.table)
      .where(and(h.ruleScope(tenantId), eq(h.rc("enabled"), true), eq(h.rc("triggerKind"), "button")))
      .orderBy(asc(h.rc("name")), asc(h.rc("id")))).map(h.toRule);
    return rows.flatMap((row) => {
      const def = toDefinition(row);
      return def.trigger.kind === "button" ? [{ row, def, t: def.trigger }] : [];
    });
  }

  /** The buttons `actor` sees on the object `type` / `id`. */
  async function buttonsFor(db: AnyPgDatabase, tenant: HostTenant, actor: ButtonActor, type: string, id: string): Promise<OfferedButton[]> {
    const rules = (await buttonRules(db, tenant.id)).filter((r) => r.t.resource === type && roleAllowed(r.t, actor));
    if (rules.length === 0) return [];
    const object = await loadObject(db, tenant, "button", type, id);
    if (!object || !visible(actor, type, object)) return [];
    return rules.filter((r) => conditionsHold(r.def, object)).map((r) => ({ ruleId: r.row.id, label: r.t.label, confirm: r.t.confirm ?? null }));
  }

  /** Writes the run of one press (idempotent per `pressId`). */
  async function pressButton(
    db: AnyPgDatabase,
    tenant: HostTenant,
    actor: ButtonActor,
    input: { ruleId: string; objectId: string; pressId: string; causation?: PlatformEventCausation | null; now?: Date },
  ): Promise<PressOutcome> {
    if (!h.hasSchedule || !h.hasTriggerKey) return { ok: false, code: "not_found" };
    const now = input.now ?? h.now();
    const [raw] = await db.select().from(h.rules.table).where(and(h.ruleScope(tenant.id), eq(h.rc("id"), input.ruleId))).limit(1);
    const row = raw ? h.toRule(raw) : null;
    if (!row || !row.enabled) return { ok: false, code: "not_found" };
    const def = toDefinition(row);
    if (def.trigger.kind !== "button") return { ok: false, code: "not_found" };
    const t = def.trigger;
    if (!roleAllowed(t, actor)) return { ok: false, code: "forbidden" };
    const object = await loadObject(db, tenant, row.id, t.resource, input.objectId);
    if (!object || !visible(actor, t.resource, object)) return { ok: false, code: "not_found" };
    if (!conditionsHold(def, object)) return { ok: false, code: "conditions" };

    const triggerKey = `button:${input.pressId}`;
    const existing = async () => {
      const [x] = await db
        .select({ id: h.uc("id") })
        .from(h.runs.table)
        .where(and(h.runScope(tenant.id), eq(h.uc("ruleId"), row.id), eq(h.uc("triggerKey"), triggerKey)))
        .limit(1);
      return (x as { id: string } | undefined) ?? null;
    };
    const before = await existing();
    if (before) return { ok: true, runId: before.id, replayed: true };
    const depth = input.causation?.depth ?? 0;
    if (depth >= LOOP_GUARD_DEPTH) return { ok: false, code: "loop_guard" };
    if (await overHourlyLimit(h, db, tenant.id, 1, now)) return { ok: false, code: "rate_limited" };

    const id = randomUUID();
    const [, name] = t.resource.split(".") as [string, string];
    const inserted = await db
      .insert(h.runs.table)
      .values({
        id,
        [h.runs.tenantKey]: tenant.id,
        ruleId: row.id,
        ruleRevision: row.revision,
        triggerKey,
        event: {
          id,
          type: BUTTON_RUN,
          occurredAt: now.toISOString(),
          subject: formatRef(h.app, name, input.objectId),
          fields: { pressedAt: now.toISOString(), pressedBy: { id: actor.userId, name: actor.name, kind: actor.kind } },
        },
        causation: ownRunCausation(id, input.causation),
        state: "pending",
        nextAttemptAt: now,
        createdAt: now,
      } as never)
      .onConflictDoNothing()
      .returning({ id: h.uc("id") });
    if (inserted.length > 0) return { ok: true, runId: id, replayed: false };
    const other = await existing();
    return other ? { ok: true, runId: other.id, replayed: true } : { ok: false, code: "not_found" };
  }

  /** State of a press's run for the person who pressed it (or a company-level principal / owner role). */
  async function buttonRun(db: AnyPgDatabase, tenant: HostTenant, actor: ButtonActor & { seesAllRuns?: boolean }, runId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(runId)) return null;
    const [raw] = await db.select().from(h.runs.table).where(and(h.runScope(tenant.id), eq(h.uc("id"), runId))).limit(1);
    const run = raw ? h.toRun(raw) : null;
    if (!run || run.event.type !== BUTTON_RUN) return null;
    const by = (run.event.fields.pressedBy ?? {}) as { id?: string | null };
    if (!actor.seesAllRuns && actor.role !== null && (!actor.userId || by.id !== actor.userId)) return null;
    const steps = (run.steps ?? []) as StepRecord[];
    const links =
      run.state === "succeeded"
        ? steps
            .filter((s) => s.status === "succeeded" && typeof s.output?.url === "string" && /^https?:\/\//.test(String(s.output.url)))
            .map((s) => ({ action: s.action, url: String(s.output!.url) }))
        : [];
    const message = run.state === "failed" || run.state === "skipped" ? runReasonText(h.texts, run, h.limits) : null;
    return { state: run.state, message, links };
  }

  return { buttonsFor, pressButton, buttonRun };
}
