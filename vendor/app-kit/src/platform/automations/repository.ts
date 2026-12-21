/**
 * Storage of rules and runs over the app's tables. Validation against the company's environment happens in
 * service.ts before anything is written here. Rules bound to a parent (FormWorks' form) take its id; the limit of
 * rules is per company.
 */
import { and, asc, count, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { nextFireTime, triggerEvents, type RuleDefinition, type StepRecord } from "../../automations";
import { brandClass, isNamedError } from "../cross-graph";
import { column, type AnyPgDatabase } from "../db";
import { selectRules, type HostCore } from "./core";
import { EXPIRE_AFTER_MS, storedRefusal } from "./policy";
import type { RuleRow, RunRow } from "./tables";

export class AutomationError extends Error {
  constructor(readonly code: "not_found" | "limit_reached") {
    super(code);
    this.name = "AutomationError";
  }
  static is(e: unknown): e is AutomationError {
    return e instanceof AutomationError || isNamedError(e, "AutomationError");
  }
}
brandClass(AutomationError, "AutomationError");

/** The public format of a stored rule (name / enabled from the columns). */
export function toDefinition(row: Pick<RuleRow, "definition" | "name" | "enabled">): RuleDefinition {
  return { ...(row.definition as Omit<RuleDefinition, "name" | "enabled">), name: row.name, enabled: row.enabled } as RuleDefinition;
}

function storedPart({ name: _n, enabled: _e, ...rest }: RuleDefinition): Record<string, unknown> {
  return rest;
}

export interface PlanClock {
  timeZone: string;
  now?: Date;
}

/** `trigger_kind` and `next_fire_at` of a definition (only for a host whose table has them). */
function triggerColumns(h: HostCore, def: Pick<RuleDefinition, "trigger" | "enabled">, clock: PlanClock): Record<string, unknown> {
  if (!h.hasSchedule) return {};
  const t = def.trigger;
  return { triggerKind: t.kind, nextFireAt: def.enabled && t.kind === "schedule" ? nextFireTime(t, clock.now ?? new Date(), clock.timeZone) : null };
}

export interface RuleScope {
  tenantId: string;
  /** The parent object (FormWorks' form); required when the rules table has a parent key. */
  parentId?: string | null;
}

export function createRepository(h: HostCore) {
  const t = h.rules.table;
  const r = h.rc;
  const parentKey = h.rules.parentKey;
  const one = async (db: AnyPgDatabase, s: RuleScope, id: string) => (await selectRules(h, db, s.tenantId, eq(r("id"), id), s.parentId))[0] ?? null;

  async function listRules(db: AnyPgDatabase, s: RuleScope): Promise<RuleRow[]> {
    const rows = await db.select().from(t).where(h.ruleScope(s.tenantId, s.parentId)).orderBy(asc(r("createdAt")), asc(r("id")));
    return rows.map(h.toRule);
  }

  async function countRules(db: AnyPgDatabase, tenantId: string): Promise<number> {
    const [row] = await db.select({ n: count() }).from(t).where(h.ruleScope(tenantId));
    return row?.n ?? 0;
  }

  const getRule = (db: AnyPgDatabase, s: RuleScope, id: string) => one(db, s, id);

  async function insertRule(db: AnyPgDatabase, s: RuleScope, def: RuleDefinition, userId: string | null, clock: PlanClock): Promise<RuleRow> {
    if (parentKey && !s.parentId) throw new Error("insertRule: rules of this app belong to a parent object (parentId)");
    return db.transaction(async (tx) => {
      // Serialize creations of one company so the limit holds under concurrency.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`automation_rules:${s.tenantId}`}, 0))`);
      if ((await countRules(tx, s.tenantId)) >= h.limits.rulesPerTenant) throw new AutomationError("limit_reached");
      const [row] = await tx
        .insert(t)
        .values({
          [h.rules.tenantKey]: s.tenantId,
          ...(parentKey ? { [parentKey]: s.parentId } : {}),
          name: def.name,
          enabled: def.enabled,
          triggerEvents: triggerEvents(def),
          ...triggerColumns(h, def, clock),
          definition: storedPart(def),
          createdBy: userId,
          updatedBy: userId,
        } as never)
        .returning();
      return h.toRule(row);
    });
  }

  async function updateRule(db: AnyPgDatabase, s: RuleScope, id: string, def: RuleDefinition, userId: string | null, clock: PlanClock): Promise<RuleRow> {
    const [row] = await db
      .update(t)
      .set({
        name: def.name,
        enabled: def.enabled,
        triggerEvents: triggerEvents(def),
        // A saved schedule is planned afresh from now; a saved (fixed) rule starts afresh.
        ...triggerColumns(h, def, clock),
        definition: storedPart(def),
        revision: sql`${r("revision")} + 1`,
        consecutiveFailures: 0,
        disabledReason: null,
        updatedBy: userId,
        updatedAt: clock.now ?? new Date(),
      } as never)
      .where(and(h.ruleScope(s.tenantId, s.parentId), eq(r("id"), id)))
      .returning();
    if (!row) throw new AutomationError("not_found");
    return h.toRule(row);
  }

  /** Enabling plans the next firing from now: the time the rule was off is not caught up. */
  async function setRuleEnabled(db: AnyPgDatabase, s: RuleScope, id: string, enabled: boolean, userId: string | null, clock: PlanClock): Promise<RuleRow> {
    const current = await one(db, s, id);
    if (!current) throw new AutomationError("not_found");
    const [row] = await db
      .update(t)
      .set({ enabled, ...triggerColumns(h, { ...toDefinition(current), enabled }, clock), consecutiveFailures: 0, disabledReason: null, updatedBy: userId, updatedAt: clock.now ?? new Date() } as never)
      .where(and(h.ruleScope(s.tenantId, s.parentId), eq(r("id"), id)))
      .returning();
    if (!row) throw new AutomationError("not_found");
    return h.toRule(row);
  }

  /** Deletes the rule; its runs go with it (cascade in the recommended schema) – deleted explicitly too. */
  async function deleteRule(db: AnyPgDatabase, s: RuleScope, id: string): Promise<void> {
    const rows = await db.delete(t).where(and(h.ruleScope(s.tenantId, s.parentId), eq(r("id"), id))).returning({ id: r("id") });
    if (rows.length === 0) throw new AutomationError("not_found");
    await db.delete(h.runs.table).where(and(h.runScope(s.tenantId), eq(h.uc("ruleId"), id)));
  }

  async function listRuns(db: AnyPgDatabase, tenantId: string, ruleId: string, opts: { limit?: number; before?: Date } = {}): Promise<RunRow[]> {
    const u = h.uc;
    const rows = await db
      .select()
      .from(h.runs.table)
      .where(and(h.runScope(tenantId), eq(u("ruleId"), ruleId), opts.before ? lt(u("createdAt"), opts.before) : undefined))
      .orderBy(desc(u("createdAt")), desc(u("id")))
      .limit(opts.limit ?? 50);
    return rows.map(h.toRun);
  }

  /** The most recent outbox event of one of the types (the dry run's sample; optionally of one parent's events). */
  async function latestEvent(db: AnyPgDatabase, tenantId: string, types: readonly string[], parentId?: string | null) {
    const ob = h.o.outbox;
    if (!ob || types.length === 0) return null;
    const oc = (k: string) => column(ob.table, k);
    const rows = (await db
      .select()
      .from(ob.table)
      .where(and(eq(oc(ob.tenantKey), tenantId), inArray(oc("type"), [...types])))
      .orderBy(desc(oc("occurredAt")), desc(oc("seq")))
      .limit(parentId && h.o.parentOfEvent ? 50 : 1)) as Array<{ id: string; type: string; occurredAt: Date; subject: string; fields: Record<string, unknown>; causation: null }>;
    if (!parentId || !h.o.parentOfEvent) return rows[0] ?? null;
    return rows.find((e) => h.o.parentOfEvent!({ ...e, causation: null }) === parentId) ?? null;
  }

  /**
   * Retention (daily job): finished runs older than `runRetentionDays`; with input redaction (FormWorks) the rendered
   * inputs of older runs are stripped too; failed runs past the retry window lose their snapshot. Cross-tenant.
   */
  async function deleteOldRuns(now: Date = h.now(), db: AnyPgDatabase = h.db()): Promise<{ deleted: number; redacted: number }> {
    const u = h.uc;
    const finished = sql`${u("state")} in ('succeeded', 'failed', 'skipped')`;
    const cutoff = new Date(now.getTime() - h.limits.runRetentionDays * 86_400_000);
    const rows = await db.delete(h.runs.table).where(and(lt(u("createdAt"), cutoff), finished)).returning({ id: u("id") });
    let redacted = 0;
    if (h.o.redactInputsAfterDays !== undefined) {
      const inputCutoff = new Date(now.getTime() - h.o.redactInputsAfterDays * 86_400_000);
      const res = await db
        .update(h.runs.table)
        .set({ snapshot: null, steps: stripInputs(h), ...(h.hasRedactedAt ? { redactedAt: now } : {}) } as never)
        .where(and(lt(u("createdAt"), inputCutoff), finished, h.hasRedactedAt ? isNull(u("redactedAt")) : undefined))
        .returning({ id: u("id") });
      redacted = res.length;
    }
    await db
      .update(h.runs.table)
      .set({ snapshot: null } as never)
      .where(
        and(
          eq(u("state"), "failed"),
          sql`${u("snapshot")} is not null`,
          sql`coalesce(${u("startedAt")}, ${u("createdAt")}) < ${new Date(now.getTime() - EXPIRE_AFTER_MS).toISOString()}::timestamptz`,
        ),
      );
    return { deleted: rows.length, redacted };
  }

  /**
   * The subject (e.g. a form response with personal data) is gone for good: drop what its runs took from it – the
   * snapshot and the rendered inputs. Call in the deleting transaction.
   */
  async function redactRunsOfSubjects(db: AnyPgDatabase, tenantId: string, subjects: readonly string[], now: Date = h.now()): Promise<number> {
    const u = h.uc;
    let n = 0;
    for (let i = 0; i < subjects.length; i += 1000) {
      const rows = await db
        .update(h.runs.table)
        .set({ snapshot: null, steps: stripInputs(h), ...(h.hasRedactedAt ? { redactedAt: now } : {}) } as never)
        .where(and(h.runScope(tenantId), inArray(sql`${u("event")}->>'subject'`, subjects.slice(i, i + 1000)), h.hasRedactedAt ? isNull(u("redactedAt")) : undefined))
        .returning({ id: u("id") });
      n += rows.length;
    }
    return n;
  }

  /**
   * "Ponów": a failed run goes back to the queue with the SAME id – completed steps re-send the same keys (replayed,
   * not repeated); the refused step gets a fresh key only when the target stored the refusal. Within 20 h of the
   * first attempt, and only while the rule is enabled (and, with parents, from the rule's parent).
   */
  async function retryRun(db: AnyPgDatabase, s: RuleScope, runId: string, now: Date = h.now()): Promise<"queued" | "not_found" | "not_failed" | "too_old" | "rule_disabled"> {
    const u = h.uc;
    const [raw] = await db.select().from(h.runs.table).where(and(h.runScope(s.tenantId), eq(u("id"), runId))).limit(1);
    if (!raw) return "not_found";
    const run = h.toRun(raw);
    const rule = await one(db, { tenantId: s.tenantId, parentId: s.parentId }, run.ruleId);
    if (!rule) return "not_found";
    if (run.state !== "failed") return "not_failed";
    if (!run.startedAt || now.getTime() - run.startedAt.getTime() > EXPIRE_AFTER_MS) return "too_old";
    if (!rule.enabled) return "rule_disabled";
    const failed = ((run.steps ?? []) as StepRecord[]).find((x) => x.status === "failed");
    const fresh = storedRefusal(failed) && failed ? { retryGeneration: run.retryGeneration + 1, retryFromStep: failed.index } : {};
    const rows = await db
      .update(h.runs.table)
      .set({ state: "pending", reason: "manual_retry", attempts: 0, nextAttemptAt: now, finishedAt: null, lockedUntil: null, ...fresh } as never)
      .where(and(h.runScope(s.tenantId), eq(u("id"), runId), eq(u("state"), "failed")))
      .returning({ id: u("id") });
    return rows.length > 0 ? "queued" : "not_failed";
  }

  return { listRules, countRules, getRule, insertRule, updateRule, setRuleEnabled, deleteRule, listRuns, latestEvent, deleteOldRuns, redactRunsOfSubjects, retryRun };
}

export type AutomationRepository = ReturnType<typeof createRepository>;

/** Step records without their rendered inputs (outcomes, errors and result envelopes stay). */
const stripInputs = (h: HostCore) => sql`coalesce((select jsonb_agg(s - 'input' - 'missing') from jsonb_array_elements(${h.uc("steps")}) as s), '[]'::jsonb)`;

/** Daily at 04:00 (after the other cleanups). */
export const AUTOMATIONS_CLEANUP_CRON = "0 4 * * *";
