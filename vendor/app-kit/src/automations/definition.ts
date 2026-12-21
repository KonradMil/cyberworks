/**
 * The public rule format (`version: 1`): a declarative JSON definition, validated by `ruleDefinitionSchema`. The same
 * document is built in the editor, sent through an API, written by an AI assistant, exported and imported – so it
 * holds no ids of the storage, only names from manifests (event types, action names) and the company's own values.
 *
 *   {
 *     "version": 1,
 *     "name": "Przegląd → karta w KanbanWorks",
 *     "enabled": true,
 *     "trigger": { "kind": "event", "event": "bookworks.booking.status_changed" },
 *     "conditions": [
 *       { "path": "event.status", "op": "eq", "value": "confirmed" },
 *       { "path": "object.service.id", "op": "eq", "value": "<service uuid>" }
 *     ],
 *     "steps": [
 *       { "id": "karta", "action": "kanbanworks.card.create",
 *         "input": { "listId": "<list uuid>", "title": "{{object.customer.lastName}} – {{object.start | datetime}}" } }
 *     ]
 *   }
 *
 * - trigger: `kind` discriminates: `event`, `schedule`, `button` (the last two added within version 1 – consumers
 *   that do not know a kind refuse the rule instead of guessing; every document written before stays valid and
 *   behaves the same).
 *   An `event` trigger names ONE event type (`"event"`) or SEVERAL of the same resource (`"events": [...]`, 2–8,
 *   e.g. created + status_changed = "booking confirmed"); exactly one of the two. Still version 1: a reader that
 *   does not know `events` refuses the rule (strict object) rather than misreading it, and every v1 document
 *   written before stays valid unchanged. Conditions and placeholders may use only the event fields that ALL
 *   listed events carry (and the object's fields).
 * - conditions: AND of all; an empty list = always.
 * - steps: run in order, the first failure stops the run. `id` names the step's output for later placeholders
 *   (`{{steps.karta.id}}`). `acknowledgedIrreversible` must be true for an action whose `effect` is `irreversible`.
 *
 * Schedule trigger (schedule.ts for the time rules): runs at a local time of the company on a recurrence, either once
 * with no object or once per object of a selection (resource + filters in the condition language over `object.*`,
 * with relative dates `today`, `today+N`, `today-N`):
 *
 *   { "kind": "schedule", "at": "08:00", "repeat": { "every": "day" },
 *     "forEach": { "resource": "bookworks.booking",
 *                  "where": [ { "path": "object.start", "op": "eq", "value": "today" },
 *                             { "path": "object.status", "op": "eq", "value": "confirmed" } ] } }
 *   "repeat": { "every": "week", "days": ["mon"] } | { "every": "month", "day": 1 } | { "every": "month", "day": "last" }
 *
 *   Placeholders `schedule.plannedAt|date|time|weekday` and, with `forEach`, `object.*` of each selected object.
 *   Rule `conditions` are checked per object, like for events.
 *
 * Button trigger: a person (or an API client) starts the rule by hand on one object:
 *
 *   { "kind": "button", "resource": "bookworks.booking", "label": "Wygeneruj umowę",
 *     "roles": ["owner", "reception"], "confirm": "Wygenerować umowę dla tej rezerwacji?" }
 *
 *   `roles`: who may press it (the hosting app's roles); the rule's `conditions` (on `object.*` only) decide on
 *   which objects the button is offered. Placeholders `object.*` and `button.pressedAt|pressedBy.id|pressedBy.name`.
 *
 * Incompatible changes get `version: 2`; readers ignore properties they do not know only where marked (`meta`).
 */
import { z } from "zod";
import { TIME_OF_DAY_RE, WEEKDAYS } from "./schedule";
import { PATH_RE } from "./template";

export const DEFINITION_VERSION = 1;

/** Defaults of the hosting app; Bookworks uses them as they are. */
export const LIMITS = {
  rulesPerTenant: 50,
  stepsPerRule: 10,
  conditionsPerRule: 20,
  /** Runs enqueued per company per rolling hour; above it a run is recorded as skipped (`rate_limited`). */
  runsPerHour: 500,
  nameMax: 120,
  /** Serialized input of one step. */
  inputBytes: 16 * 1024,
  /** Final failures in a row after which the rule is disabled automatically. */
  failuresToDisable: 5,
  /** Attempts of one run (the first + retries of transient failures). */
  maxAttempts: 5,
  /** Run log retention. */
  runRetentionDays: 30,
} as const;

export const EVENT_TYPE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/;
export const ACTION_NAME_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2}$/;
export const STEP_ID_RE = /^[a-z][a-z0-9_]{0,39}$/;

export const OPERATORS = ["eq", "neq", "in", "empty", "filled", "gt", "lt"] as const;
export type Operator = (typeof OPERATORS)[number];
/** Operators without an operand. */
export const UNARY_OPERATORS: readonly Operator[] = ["empty", "filled"];

const scalar = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
export type Scalar = z.infer<typeof scalar>;

/** Most event types one rule may react to. */
export const MAX_TRIGGER_EVENTS = 8;

const eventType = z.string().regex(EVENT_TYPE_RE);

/** `{app}.{resource}` – a resource type of the platform. */
export const RESOURCE_TYPE_RE = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_]*$/;
export const ROLE_RE = /^[a-z][a-z0-9_]{0,30}$/;

export const TRIGGER_KINDS = ["event", "schedule", "button"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

/** Limits of the schedule and button triggers. */
export const TRIGGER_LIMITS = {
  /** Filters of one selection. */
  selectionFilters: 10,
  /** Runs one firing starts at most (one per selected object); the rest is skipped with a log entry. */
  objectsPerFiring: 100,
  buttonLabelMax: 40,
  buttonConfirmMax: 300,
} as const;

const repeatSchema = z.discriminatedUnion("every", [
  z.strictObject({ every: z.literal("day") }),
  z.strictObject({
    every: z.literal("week"),
    days: z
      .array(z.enum(WEEKDAYS))
      .min(1)
      .max(7)
      .refine((d) => new Set(d).size === d.length, "weekdays must be unique"),
  }),
  z.strictObject({ every: z.literal("month"), day: z.union([z.int().min(1).max(31), z.literal("last")]) }),
]);

/** A selection filter: a condition on the selected object (`object.*`); date operands may be relative. */
export const selectionFilterSchema = z
  .strictObject({
    path: z.string().regex(PATH_RE).refine((p) => p.startsWith("object."), "a selection filters the object's fields (object.*)"),
    op: z.enum(OPERATORS),
    value: z.union([scalar, z.array(scalar).min(1).max(100)]).optional(),
  })
  .superRefine((c, ctx) => checkOperand(c, ctx));

const selectionSchema = z.strictObject({
  resource: z.string().regex(RESOURCE_TYPE_RE),
  where: z.array(selectionFilterSchema).max(TRIGGER_LIMITS.selectionFilters),
});

const scheduleTriggerSchema = z.strictObject({
  kind: z.literal("schedule"),
  /** Local time of the company, `HH:MM`. */
  at: z.string().regex(TIME_OF_DAY_RE, "expected HH:MM (24-hour)"),
  repeat: repeatSchema,
  /** Absent: the rule runs once per firing without an object. */
  forEach: selectionSchema.optional(),
});

const buttonTriggerSchema = z.strictObject({
  kind: z.literal("button"),
  resource: z.string().regex(RESOURCE_TYPE_RE),
  label: z.string().trim().min(1).max(TRIGGER_LIMITS.buttonLabelMax),
  roles: z
    .array(z.string().regex(ROLE_RE))
    .min(1)
    .max(10)
    .refine((r) => new Set(r).size === r.length, "roles must be unique"),
  /** Asked before the run starts (a confirmation dialog); absent = no question. */
  confirm: z.string().trim().min(1).max(TRIGGER_LIMITS.buttonConfirmMax).optional(),
});

export const triggerSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("event"),
      event: eventType.optional(),
      events: z.array(eventType).min(2).max(MAX_TRIGGER_EVENTS).optional(),
    })
    .superRefine((t, ctx) => {
      if ((t.event === undefined) === (t.events === undefined)) {
        ctx.addIssue({ code: "custom", path: ["event"], message: "exactly one of event and events is required" });
      }
      if (t.events && new Set(t.events).size !== t.events.length) ctx.addIssue({ code: "custom", path: ["events"], message: "event types must be unique" });
    }),
  scheduleTriggerSchema,
  buttonTriggerSchema,
]);

export const conditionSchema = z
  .strictObject({
    path: z.string().regex(PATH_RE).refine((p) => !p.startsWith("steps."), "conditions read the event and its object only"),
    op: z.enum(OPERATORS),
    value: z.union([scalar, z.array(scalar).min(1).max(100)]).optional(),
  })
  .superRefine((c, ctx) => checkOperand(c, ctx));

function checkOperand(c: { op: Operator; value?: Scalar | Scalar[] }, ctx: z.RefinementCtx): void {
  const unary = UNARY_OPERATORS.includes(c.op);
  if (unary && c.value !== undefined) ctx.addIssue({ code: "custom", path: ["value"], message: "this operator takes no value" });
  if (!unary && c.value === undefined) ctx.addIssue({ code: "custom", path: ["value"], message: "value is required" });
  if (c.op === "in" && c.value !== undefined && !Array.isArray(c.value)) {
    ctx.addIssue({ code: "custom", path: ["value"], message: "expected a list of values" });
  }
  if (c.op !== "in" && Array.isArray(c.value)) ctx.addIssue({ code: "custom", path: ["value"], message: "expected one value" });
}

export const stepSchema = z.strictObject({
  id: z.string().regex(STEP_ID_RE),
  action: z.string().regex(ACTION_NAME_RE),
  input: z.record(z.string(), z.unknown()),
  acknowledgedIrreversible: z.boolean().optional(),
});

export const ruleDefinitionSchema = z
  .strictObject({
    version: z.literal(DEFINITION_VERSION),
    name: z.string().trim().min(1).max(LIMITS.nameMax),
    enabled: z.boolean(),
    trigger: triggerSchema,
    conditions: z.array(conditionSchema).max(LIMITS.conditionsPerRule),
    steps: z.array(stepSchema).min(1).max(LIMITS.stepsPerRule),
    /** Free-form, ignored by the engine (editor hints, origin of an import). */
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.steps.forEach((s, i) => {
      if (seen.has(s.id)) ctx.addIssue({ code: "custom", path: ["steps", i, "id"], message: "step ids must be unique" });
      seen.add(s.id);
      if (JSON.stringify(s.input).length > LIMITS.inputBytes) {
        ctx.addIssue({ code: "custom", path: ["steps", i, "input"], message: `input larger than ${LIMITS.inputBytes} bytes` });
      }
    });
  });

export type Trigger = z.infer<typeof triggerSchema>;
export type EventTrigger = Extract<Trigger, { kind: "event" }>;
export type ScheduleTrigger = Extract<Trigger, { kind: "schedule" }>;
export type ButtonTrigger = Extract<Trigger, { kind: "button" }>;
export type SelectionFilter = z.infer<typeof selectionFilterSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type Step = z.infer<typeof stepSchema>;
export type RuleDefinition = z.infer<typeof ruleDefinitionSchema>;

/** The event types a rule reacts to (empty for trigger kinds without events). */
export function triggerEvents(def: Pick<RuleDefinition, "trigger">): string[] {
  if (def.trigger.kind !== "event") return [];
  return def.trigger.events ?? (def.trigger.event ? [def.trigger.event] : []);
}

/** `{ kind: "event", … }` in its canonical form: `event` for one type, `events` for several. */
export function eventTrigger(types: readonly string[]): Trigger {
  return types.length === 1 ? { kind: "event", event: types[0]! } : { kind: "event", events: [...types] };
}

/** The resource type a rule's runs carry as `object` (null: none – a schedule without `forEach`, or unknown). */
export function triggerResource(trigger: Trigger): string | null {
  if (trigger.kind === "schedule") return trigger.forEach?.resource ?? null;
  if (trigger.kind === "button") return trigger.resource;
  return null;
}

/** App key of an action name (`kanbanworks.card.create` → `kanbanworks`). */
export const appOfAction = (action: string) => action.slice(0, action.indexOf("."));
