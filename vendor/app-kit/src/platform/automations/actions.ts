/**
 * Automation rules through the API (contract §3.9 building tools): create / update / enable / disable / delete /
 * test (read effect) / environment (read effect) and `run_button` (data, not configuration), on the same service as
 * the settings screen. The input is the public rule format v1; rights are the app's (`requireManager` – Bookworks:
 * the owner, an API key acting as the owner, apps never; `canRead` for test / environment).
 * Rules are configuration: no platform events.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ruleDefinitionSchema } from "../../automations";
import { defineAction, failures, objectId, type ActionDef } from "../actions";
import type { AnyPgDatabase } from "../db";
import { currentCausation } from "../events/causation";
import type { BasePrincipal } from "../principal";
import type { HostCore, HostTenant } from "./core";
import type { IssueMessage } from "./messages";
import { AutomationError, createRepository, toDefinition } from "./repository";
import { createService, type SaveResult } from "./service";
import { createButtons, type ButtonActor, type ButtonOptions } from "./buttons";

export interface AutomationActionContext<P extends BasePrincipal> {
  principal: P;
  /** The action's savepoint. */
  db: AnyPgDatabase;
  tenant: HostTenant;
  now: Date;
}

export interface AutomationActionsOptions<AC, P extends BasePrincipal> {
  access(ctx: AC): AutomationActionContext<P>;
  scopes: { read: string; write: string };
  canRead(principal: P): boolean;
  /** Throws `failures.forbidden(...)` when the principal may not change rules (apps never may – §3.9). */
  requireManager(principal: P): void;
  /** Local user id of a person (created / updated by); null for company-level principals. */
  userIdOf(ctx: AC): Promise<string | null>;
  /** `{app}.automation.environment`'s data (the app's own rich description – triggers, actions, presets…). */
  environmentData?(ctx: AC): Promise<Record<string, unknown>>;
  /** Rules bound to a parent (FormWorks): the create input's parent property and its resource type. */
  parent?: { property: string; resourceType: string; doc?: { title: string; description?: string } };
  /** `run_button`: the write scope of each button resource type (the action's scope = the first one). */
  buttonScopes?: Record<string, string>;
  buttonOptions?: ButtonOptions;
  /**
   * `run_button`'s `objectId` picker hint (`x-mikroapps-resource`, §4): the button resource type – e.g.
   * `signworks.envelope`. Must be a resource type of the app's manifest. Omitted: no hint (0.2.0 behaviour).
   */
  buttonResourceHint?: string;
  presserName?(ctx: AC): Promise<string>;
  runsUrl?(ruleId: string): string;
  titles?: Partial<Record<"create" | "update" | "enable" | "disable" | "delete" | "test" | "environment" | "runButton", { title: string; description: string }>>;
  userMessages?: Partial<{ ruleLimit: (max: number) => string; ruleNeedsFix: (problems: string) => string; notButton: string; forbidden: string; readForbidden: string; buttonForbidden: string; conditions: string; rateLimited: (max: number) => string; loopGuard: string }>;
}

const DEFAULT_TITLES = {
  create: { title: "Utwórz automatyzację", description: "Tworzy regułę automatyzacji w formacie v1 (sprawdzaną z bieżącym środowiskiem firmy)." },
  update: { title: "Zmień automatyzację", description: "Zastępuje definicję reguły." },
  enable: { title: "Włącz automatyzację", description: "Włącza regułę (po ponownym sprawdzeniu)." },
  disable: { title: "Wyłącz automatyzację", description: "Wyłącza regułę." },
  delete: { title: "Usuń automatyzację", description: "Usuwa regułę i jej dziennik uruchomień." },
  test: { title: "Sprawdź automatyzację", description: "Sprawdza regułę i pokazuje próbne wykonanie na ostatnim zdarzeniu – nic nie zmienia." },
  environment: { title: "Środowisko automatyzacji", description: "Zdarzenia, pola, akcje i limity, których mogą używać reguły." },
  runButton: { title: "Kliknij przycisk automatyzacji", description: "Uruchamia regułę z wyzwalaczem „Przycisk” dla jednego obiektu – tak jak kliknięcie w panelu." },
};

const DEFAULT_MESSAGES = {
  ruleLimit: (max: number) => `Firma może mieć najwyżej ${max} reguł. Usuń regułę, której już nie potrzebujesz.`,
  ruleNeedsFix: (problems: string) => `Reguły nie można włączyć, bo wymaga poprawy: ${problems}`,
  notButton: "Ta reguła nie jest uruchamiana przyciskiem albo jest wyłączona.",
  forbidden: "Twoja rola nie pozwala uruchomić tej reguły.",
  conditions: "Ta reguła nie jest dostępna dla tego obiektu – jej warunki nie są spełnione.",
  rateLimited: (max: number) => `Przekroczono limit ${max} uruchomień automatyzacji na godzinę. Spróbuj później.`,
  loopGuard: "Łańcuch automatyzacji jest za długi (ochrona przed zapętleniem).",
};

const issueSchema = z.object({ path: z.string(), message: z.string(), allowed: z.array(z.string()).optional() });

export const automationTestOutput = z.object({
  issues: z.array(issueSchema),
  event: z.object({ id: z.string(), occurredAt: z.string(), subject: z.string(), url: z.string().nullable() }).nullable(),
  trigger: z.enum(["event", "schedule", "button"]).optional(),
  matched: z.int().optional(),
  matches: z.boolean().nullable(),
  conditions: z.array(z.object({ index: z.int(), holds: z.boolean() })),
  steps: z.array(z.record(z.string(), z.unknown())),
});

export function automationActions<AC, P extends BasePrincipal>(h: HostCore, o: AutomationActionsOptions<AC, P>): ActionDef<AC>[] {
  const repo = createRepository(h);
  const service = createService(h);
  const buttons = createButtons(h, o.buttonOptions);
  const titles = { ...DEFAULT_TITLES, ...o.titles };
  const msg = { ...DEFAULT_MESSAGES, ...o.userMessages };
  /** 0.2.0 had one `forbidden` text; the specific ones default to it. */
  const readForbidden = o.userMessages?.readForbidden ?? msg.forbidden;
  const buttonForbidden = o.userMessages?.buttonForbidden ?? msg.forbidden;
  const ruleId = () => objectId(`${h.app}.automation`, { title: "Reguła", description: "Identyfikator reguły automatyzacji." });
  const details = (issues: readonly IssueMessage[]) => issues.map((i) => ({ path: `/definition${i.path}`, message: i.message, ...(i.allowed ? { allowed: i.allowed } : {}) }));
  const scopeOf = (c: AutomationActionContext<P>) => ({ tenantId: c.tenant.id });

  function saved(res: SaveResult): string {
    if (res.ok) return res.rule.id;
    if (res.issues.length > 0) throw failures.validation(details(res.issues));
    if (res.error === "scripts_forbidden") throw failures.forbidden("only the company owner may change script code", res.issues[0]?.message ?? h.texts.runErrors.scriptsOwnerOnly);
    if (res.error === "limit_reached") throw failures.conflict(`at most ${h.limits.rulesPerTenant} rules per company`, msg.ruleLimit(h.limits.rulesPerTenant));
    throw failures.notFound();
  }

  const readGuard = (p: P) => {
    if (!o.canRead(p)) throw failures.forbidden("the principal may not read automations", readForbidden);
  };

  const buttonObjectDoc = { title: "Obiekt", description: "Identyfikator obiektu, przy którym kliknąć przycisk (rodzaj zgodny z trigger.resource reguły)." };
  const buttonObjectId = () => (o.buttonResourceHint ? objectId(o.buttonResourceHint, buttonObjectDoc) : z.uuid().meta(buttonObjectDoc));

  const parentProp = o.parent;
  const createInput = parentProp
    ? z.strictObject({ [parentProp.property]: objectId(parentProp.resourceType, parentProp.doc), definition: ruleDefinitionSchema })
    : z.strictObject({ definition: ruleDefinitionSchema });

  const actions: ActionDef<AC>[] = [
    defineAction<AC, z.ZodObject>({
      resource: "automation",
      verb: "create",
      scope: o.scopes.write,
      effect: "write",
      ...titles.create,
      input: createInput,
      async run(ctx, input) {
        const c = o.access(ctx);
        o.requireManager(c.principal);
        const i = input as Record<string, unknown>;
        const parentId = parentProp ? String(i[parentProp.property]) : null;
        return saved(await service.saveRule(c.db, c.tenant, { tenantId: c.tenant.id, parentId }, i.definition, { userId: await o.userIdOf(ctx), now: c.now, role: c.principal.role }));
      },
    }),
    defineAction<AC, z.ZodObject>({
      resource: "automation",
      verb: "update",
      scope: o.scopes.write,
      effect: "write",
      ...titles.update,
      input: z.strictObject({ automationId: ruleId(), definition: ruleDefinitionSchema }),
      async run(ctx, input) {
        const c = o.access(ctx);
        o.requireManager(c.principal);
        const { automationId, definition } = input as { automationId: string; definition: unknown };
        const row = await repo.getRule(c.db, scopeOf(c), automationId);
        if (!row) throw failures.notFound();
        return saved(await service.saveRule(c.db, c.tenant, { tenantId: c.tenant.id, parentId: row.parentId }, definition, { id: automationId, userId: await o.userIdOf(ctx), now: c.now, role: c.principal.role }));
      },
    }),
    ...(["enable", "disable"] as const).map((verb) =>
      defineAction<AC, z.ZodObject>({
        resource: "automation",
        verb,
        scope: o.scopes.write,
        effect: "write",
        ...titles[verb],
        input: z.strictObject({ automationId: ruleId() }),
        async run(ctx, input) {
          const c = o.access(ctx);
          o.requireManager(c.principal);
          const res = await service.enableRule(c.db, c.tenant, scopeOf(c), (input as { automationId: string }).automationId, verb === "enable", await o.userIdOf(ctx), c.now);
          if (res.ok) return res.rule.id;
          if (res.issues.length === 0) throw failures.notFound();
          const problems = res.issues.slice(0, 3).map((i) => i.message).join(" ");
          throw failures.conflict("the rule does not validate against the current environment", msg.ruleNeedsFix(problems), { details: details(res.issues) });
        },
      }),
    ),
    defineAction<AC, z.ZodObject>({
      resource: "automation",
      verb: "delete",
      scope: o.scopes.write,
      effect: "irreversible",
      returnsObject: false,
      ...titles.delete,
      input: z.strictObject({ automationId: ruleId() }),
      async run(ctx, input) {
        const c = o.access(ctx);
        o.requireManager(c.principal);
        try {
          await repo.deleteRule(c.db, scopeOf(c), (input as { automationId: string }).automationId);
        } catch (e) {
          if (AutomationError.is(e)) throw failures.notFound();
          throw e;
        }
        return null;
      },
    }),
    defineAction<AC, z.ZodObject>({
      resource: "automation",
      verb: "test",
      scope: o.scopes.read,
      effect: "read",
      ...titles.test,
      output: automationTestOutput,
      input: z
        .strictObject({ automationId: ruleId().optional(), definition: ruleDefinitionSchema.optional() })
        .superRefine((v, c) => {
          if ((v.automationId === undefined) === (v.definition === undefined)) {
            c.addIssue({ code: "custom", path: ["automationId"], message: "exactly one of automationId and definition is required" });
          }
        }),
      async run(ctx, input) {
        const c = o.access(ctx);
        readGuard(c.principal);
        const i = input as { automationId?: string; definition?: unknown };
        let raw: unknown = i.definition;
        let parentId: string | null = null;
        if (i.automationId) {
          const row = await repo.getRule(c.db, scopeOf(c), i.automationId);
          if (!row) throw failures.notFound();
          raw = toDefinition(row);
          parentId = row.parentId;
        }
        const res = await service.testRule(c.db, c.tenant, { tenantId: c.tenant.id, parentId }, raw, c.now);
        const pv = res.preview;
        const issues = details(res.issues);
        if (pv.kind === "ok") {
          return {
            data: { issues, event: pv.event, trigger: pv.trigger, ...(pv.matched !== undefined ? { matched: pv.matched } : {}), matches: pv.preview.matches, conditions: pv.preview.conditions, steps: pv.preview.steps as unknown as Record<string, unknown>[] },
          };
        }
        if (pv.kind === "no_object") return { data: { issues, event: null, trigger: pv.trigger, matched: 0, matches: null, conditions: [], steps: [] } };
        return { data: { issues, event: null, matches: null, conditions: [], steps: [] } };
      },
    }),
  ];

  if (o.environmentData) {
    const envData = o.environmentData;
    actions.push(
      defineAction<AC, z.ZodObject>({
        resource: "automation",
        verb: "environment",
        scope: o.scopes.read,
        effect: "read",
        ...titles.environment,
        output: z.record(z.string(), z.unknown()),
        input: z.strictObject({}),
        async run(ctx) {
          readGuard(o.access(ctx).principal);
          return { data: await envData(ctx) };
        },
      }),
    );
  }

  const buttonScopes = o.buttonScopes ?? {};
  const firstScope = Object.values(buttonScopes)[0];
  if (h.hasSchedule && firstScope) {
    actions.push(
      defineAction<AC, z.ZodObject>({
        resource: "automation",
        verb: "run_button",
        scope: firstScope,
        effect: "write",
        ...titles.runButton,
        output: z.object({ runId: z.uuid(), state: z.enum(["pending", "running", "succeeded", "failed", "skipped"]), runsUrl: z.string().nullable() }),
        input: z.strictObject({ automationId: ruleId(), objectId: buttonObjectId() }),
        async run(ctx, input) {
          const c = o.access(ctx);
          const p = c.principal;
          const i = input as { automationId: string; objectId: string };
          const row = await repo.getRule(c.db, scopeOf(c), i.automationId);
          const def = row ? toDefinition(row) : null;
          if (!row || !def || def.trigger.kind !== "button" || !row.enabled) throw failures.notFound(msg.notButton);
          const needed = buttonScopes[def.trigger.resource];
          if (needed && !p.scopes.has(needed)) throw failures.forbidden(`required scope: ${needed}`, buttonForbidden);
          const actor: ButtonActor = { role: p.role, userId: await o.userIdOf(ctx), name: o.presserName ? await o.presserName(ctx) : p.subjectType === "user" ? p.subject : p.clientId, kind: p.subjectType, clientId: p.clientId };
          // The pipeline replays a repeated Idempotency-Key; a new key is a new press.
          const res = await buttons.pressButton(c.db, c.tenant, actor, { ruleId: row.id, objectId: i.objectId, pressId: randomUUID(), causation: currentCausation(), now: c.now });
          if (!res.ok) {
            switch (res.code) {
              case "not_found":
                throw failures.notFound();
              case "forbidden":
                throw failures.forbidden("the person's role may not press this button", buttonForbidden);
              case "conditions":
                throw failures.conflict("the rule's conditions do not hold for this object", msg.conditions);
              case "rate_limited":
                throw failures.conflict("hourly automation run limit reached", msg.rateLimited(h.limits.runsPerHour));
              case "loop_guard":
                throw failures.conflict("causation chain too deep", msg.loopGuard);
            }
          }
          return { data: { runId: res.runId, state: "pending", runsUrl: o.runsUrl ? o.runsUrl(row.id) : null } };
        },
      }),
    );
  }
  return actions;
}
