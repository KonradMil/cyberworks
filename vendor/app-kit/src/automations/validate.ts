/**
 * Validating a rule against what the company can use right now (its environment): the trigger's event and object
 * fields (custom fields and current options included) and the actions on offer (own actions, and other apps' actions
 * from the portal catalogue the manifest `requires` allows).
 *
 * Run at save time (placeholders allowed, see json-schema.ts "dynamic mode") and again before every run – so a rule
 * referencing a deleted service, custom field, select option or an app that was disabled fails VISIBLY with a reason
 * instead of silently never matching.
 *
 * Issues carry a JSON Pointer into the definition and a code; the hosting app turns them into its own language.
 */
import { z } from "zod";
import { ruleDefinitionSchema, triggerEvents, UNARY_OPERATORS, type Condition, type RuleDefinition, type TriggerKind } from "./definition";
import { isDateOperand, WEEKDAYS } from "./schedule";
import { validateJsonSchema, type FieldInfo, type JsonSchema, type SchemaIssue } from "./json-schema";
import { closest, closestPaths } from "../suggest";
import { collectPlaceholders, FORMATTERS, type TemplateError } from "./template";

export interface TriggerInfo {
  /** Event type, e.g. `bookworks.booking.status_changed`. */
  event: string;
  title: string;
  /** Resource type of the event's subject (`bookworks.booking`); null = no object is loaded. */
  resource: string | null;
  /** Readable values: `event.*` (the event's fields) and `object.*` (the object, custom fields included). */
  fields: FieldInfo[];
}

/** Why an action that exists in some manifest cannot be used by this company now. */
export type UnavailableReason = "app_not_enabled" | "scope_not_required";

export interface ActionInfo {
  /** `{app}.{resource}.{verb}`. */
  name: string;
  app: string;
  /** Display name of the app (`KanbanWorks`). */
  appName: string;
  title: string;
  description?: string;
  effect: "write" | "irreversible";
  input: JsonSchema;
  /** Fields of the returned object relative to it (`id`, `title`), or null when unknown – then any path is allowed. */
  output: FieldInfo[] | null;
  unavailable?: UnavailableReason;
}

/** A resource a schedule can select objects of, or a button can be placed on. */
export interface SelectableInfo {
  /** Resource type (`bookworks.booking`). */
  resource: string;
  title: string;
  /** Readable / filterable values of one object (`object.*`, custom fields included). */
  fields: FieldInfo[];
  /** May be selected by a schedule's `forEach`. */
  schedule: boolean;
  /** May carry a button. */
  button: boolean;
}

export interface RuleEnv {
  triggers: readonly TriggerInfo[];
  actions: readonly ActionInfo[];
  /** Trigger kinds the hosting app runs; absent = `["event"]` (a host that does not run the others refuses them). */
  triggerKinds?: readonly TriggerKind[];
  /** Resources for `schedule.forEach` and `button.resource`. */
  selectable?: readonly SelectableInfo[];
  /** Roles a button may name (the hosting app's panel roles); absent = not checked. */
  roles?: readonly string[];
}

/** `schedule.*` values of a schedule trigger. */
export const SCHEDULE_FIELDS: readonly FieldInfo[] = [
  { path: "schedule.plannedAt", kind: "instant" },
  { path: "schedule.date", kind: "date" },
  { path: "schedule.time", kind: "string" },
  { path: "schedule.weekday", kind: "enum", options: WEEKDAYS.map((d) => ({ value: d, label: d })), strictOptions: true },
];

/** `button.*` values of a button trigger (the press). */
export const BUTTON_FIELDS: readonly FieldInfo[] = [
  { path: "button.pressedAt", kind: "instant" },
  { path: "button.pressedBy.id", kind: "string", nullable: true },
  { path: "button.pressedBy.name", kind: "string" },
];

/**
 * `allowed`: for a name that does not exist (event type, field / value path, action, formatter, step) the valid
 * names closest to it – so a person or an assistant can fix it without guessing.
 */
export type RuleIssue = (
  | { path: string; code: "invalid"; message: string }
  | { path: string; code: "unknown_trigger"; event: string }
  | { path: string; code: "unsupported_trigger"; kind: string }
  | { path: string; code: "unknown_resource"; resource: string }
  | { path: string; code: "unknown_role"; role: string }
  | { path: string; code: "mixed_resources"; events: string[] }
  | { path: string; code: "unknown_field"; field: string }
  | { path: string; code: "unknown_option"; field: string; value: unknown }
  | { path: string; code: "operator_type"; field: string }
  | { path: string; code: "value_type"; field: string; expected: string }
  | { path: string; code: "unknown_action"; action: string }
  | { path: string; code: "action_unavailable"; action: string; reason: UnavailableReason }
  | { path: string; code: "irreversible_not_acknowledged"; action: string }
  | { path: string; code: "input"; issue: SchemaIssue }
  | { path: string; code: "template"; error: TemplateError }
  | { path: string; code: "unknown_value"; value: string }
  | { path: string; code: "unknown_step"; step: string }
) & { allowed?: string[] };

const ptr = (...parts: Array<string | number>) => parts.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** Exact field, or a path below a field whose inner shape is not described (object / array / unknown). */
export function findField(fields: readonly FieldInfo[], path: string): FieldInfo | null {
  const exact = fields.find((f) => f.path === path);
  if (exact) return exact;
  const parent = fields.find((f) => (f.kind === "object" || f.kind === "array" || f.kind === "unknown") && path.startsWith(`${f.path}.`));
  return parent ? { path, kind: "unknown" } : null;
}

/** A placeholder may also name a whole group (`object.service`) whose members are described. */
function isKnownValue(fields: readonly FieldInfo[], path: string): boolean {
  return findField(fields, path) !== null || fields.some((f) => f.path.startsWith(`${path}.`));
}

const ORDERABLE = new Set(["number", "instant", "date", "unknown"]);

function checkCondition(c: Condition, base: string, fields: readonly FieldInfo[], out: RuleIssue[], opts: { relativeDates?: boolean } = {}): void {
  const field = findField(fields, c.path);
  if (!field) {
    out.push({ path: `${base}/path`, code: "unknown_field", field: c.path, allowed: closestPaths(c.path, fields.map((f) => f.path)) });
    return;
  }
  if ((c.op === "gt" || c.op === "lt") && !ORDERABLE.has(field.kind)) {
    out.push({ path: `${base}/op`, code: "operator_type", field: c.path });
    return;
  }
  if (UNARY_OPERATORS.includes(c.op)) return;
  const values = Array.isArray(c.value) ? c.value : [c.value];
  values.forEach((v, j) => {
    const vPath = Array.isArray(c.value) ? `${base}/value/${j}` : `${base}/value`;
    if (v === null) return;
    if (opts.relativeDates && (field.kind === "instant" || field.kind === "date") && !isDateOperand(v)) {
      out.push({ path: vPath, code: "value_type", field: c.path, expected: "date" });
    } else if (field.kind === "number" && typeof v !== "number") out.push({ path: vPath, code: "value_type", field: c.path, expected: "number" });
    else if (field.kind === "boolean" && typeof v !== "boolean") out.push({ path: vPath, code: "value_type", field: c.path, expected: "boolean" });
    else if (field.strictOptions && field.options && !field.options.some((o) => o.value === v)) {
      out.push({ path: vPath, code: "unknown_option", field: c.path, value: v });
    }
  });
}

/**
 * The trigger as one `TriggerInfo`: for several events of one resource, the fields every event carries (by path; the
 * first event's description wins) – so conditions and placeholders only use what is there whichever event fired.
 */
export function combineTriggers(infos: readonly TriggerInfo[]): TriggerInfo | null {
  if (infos.length === 0) return null;
  if (infos.length === 1) return infos[0]!;
  const [first, ...rest] = infos;
  return {
    event: infos.map((t) => t.event).join(","),
    title: infos.map((t) => t.title).join(" / "),
    resource: first!.resource,
    fields: first!.fields.filter((f) => rest.every((t) => t.fields.some((g) => g.path === f.path))),
  };
}

function combinedTrigger(def: RuleDefinition, env: RuleEnv, issues: RuleIssue[]): TriggerInfo | null {
  const types = triggerEvents(def);
  const path = def.trigger.kind === "event" && def.trigger.events ? "/trigger/events" : "/trigger/event";
  const infos: TriggerInfo[] = [];
  types.forEach((type, i) => {
    const t = env.triggers.find((x) => x.event === type);
    if (t) infos.push(t);
    else issues.push({ path: path === "/trigger/events" ? `${path}/${i}` : path, code: "unknown_trigger", event: type, allowed: env.triggers.map((x) => x.event) });
  });
  if (types.length === 0) issues.push({ path, code: "unknown_trigger", event: def.trigger.kind });
  if (infos.length !== types.length || infos.length === 0) return null;
  if (new Set(infos.map((t) => t.resource)).size > 1) {
    issues.push({ path, code: "mixed_resources", events: types });
    return null;
  }
  return combineTriggers(infos);
}

/** The readable values of a schedule / button rule (as one `TriggerInfo`), with its own trigger checks. */
function otherTrigger(def: RuleDefinition, env: RuleEnv, issues: RuleIssue[]): TriggerInfo | null {
  const t = def.trigger;
  if (t.kind === "event") return null;
  const kinds = env.triggerKinds ?? ["event"];
  if (!kinds.includes(t.kind)) {
    issues.push({ path: "/trigger/kind", code: "unsupported_trigger", kind: t.kind, allowed: [...kinds] });
    return null;
  }
  const pick = (resource: string, path: string, use: "schedule" | "button") => {
    const options = (env.selectable ?? []).filter((x) => x[use]);
    const found = options.find((x) => x.resource === resource);
    if (!found) issues.push({ path, code: "unknown_resource", resource, allowed: options.map((x) => x.resource) });
    return found ?? null;
  };
  if (t.kind === "schedule") {
    if (!t.forEach) return { event: "schedule", title: "schedule", resource: null, fields: [...SCHEDULE_FIELDS] };
    const sel = pick(t.forEach.resource, "/trigger/forEach/resource", "schedule");
    if (!sel) return null;
    t.forEach.where.forEach((c, i) => checkCondition(c, ptr("trigger", "forEach", "where", i), sel.fields, issues, { relativeDates: true }));
    return { event: "schedule", title: sel.title, resource: sel.resource, fields: [...SCHEDULE_FIELDS, ...sel.fields] };
  }
  if (env.roles) {
    t.roles.forEach((role, i) => {
      if (!env.roles!.includes(role)) issues.push({ path: ptr("trigger", "roles", i), code: "unknown_role", role, allowed: [...env.roles!] });
    });
  }
  const target = pick(t.resource, "/trigger/resource", "button");
  if (!target) return null;
  return { event: "button", title: target.title, resource: target.resource, fields: [...BUTTON_FIELDS, ...target.fields] };
}

/** Every value a rule may read (conditions and placeholders, without `steps.*`); null when the trigger is unusable. */
export function ruleFields(def: RuleDefinition, env: RuleEnv): FieldInfo[] | null {
  const issues: RuleIssue[] = [];
  const t = def.trigger.kind === "event" ? combinedTrigger(def, env, issues) : otherTrigger(def, env, issues);
  return t?.fields ?? null;
}

/**
 * All issues of `raw` (any JSON) against `env`. `mode: "save"` allows placeholders in inputs; `"run"` is used by the
 * runner before rendering (the same checks – inputs are validated strictly after rendering by the engine).
 */
export function validateRule(raw: unknown, env: RuleEnv): { definition: RuleDefinition | null; issues: RuleIssue[] } {
  const parsed = ruleDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      definition: null,
      issues: parsed.error.issues.map((iss) => ({ path: ptr(...(iss.path as Array<string | number>)), code: "invalid" as const, message: iss.message })),
    };
  }
  const def = parsed.data;
  const issues: RuleIssue[] = [];

  const trigger = def.trigger.kind === "event" ? combinedTrigger(def, env, issues) : otherTrigger(def, env, issues);
  const fields = trigger?.fields ?? [];
  if (trigger) {
    // A button's conditions decide where it is offered – before any press, so they read the object only.
    const condFields = def.trigger.kind === "button" ? fields.filter((f) => f.path.startsWith("object.")) : fields;
    def.conditions.forEach((c, i) => checkCondition(c, ptr("conditions", i), condFields, issues));
  }

  def.steps.forEach((step, i) => {
    const base = ptr("steps", i);
    const action = env.actions.find((a) => a.name === step.action);
    if (!action) {
      issues.push({
        path: `${base}/action`,
        code: "unknown_action",
        action: step.action,
        allowed: closest(step.action, env.actions.filter((a) => !a.unavailable).map((a) => a.name), 10),
      });
    } else {
      if (action.unavailable) issues.push({ path: `${base}/action`, code: "action_unavailable", action: step.action, reason: action.unavailable });
      if (action.effect === "irreversible" && step.acknowledgedIrreversible !== true) {
        issues.push({ path: `${base}/acknowledgedIrreversible`, code: "irreversible_not_acknowledged", action: step.action });
      }
      for (const issue of validateJsonSchema(action.input, step.input, { dynamic: true })) {
        issues.push({ path: `${base}/input${issue.path}`, code: "input", issue });
      }
    }
    for (const ph of collectPlaceholders(step.input)) {
      const at = `${base}/input${ph.pointer}`;
      if (ph.error) {
        issues.push({ path: at, code: "template", error: ph.error, ...(ph.error.code === "unknown_formatter" ? { allowed: [...FORMATTERS] } : {}) });
        continue;
      }
      const path = ph.placeholder!.path;
      if (path.startsWith("steps.")) {
        const [, stepId, ...rest] = path.split(".");
        const earlier = def.steps.slice(0, i).find((s) => s.id === stepId);
        if (!earlier) {
          issues.push({ path: at, code: "unknown_step", step: stepId!, allowed: def.steps.slice(0, i).map((s) => s.id) });
          continue;
        }
        const out = env.actions.find((a) => a.name === earlier.action)?.output;
        if (out && rest.length > 0 && !isKnownValue(out, rest.join("."))) {
          issues.push({ path: at, code: "unknown_value", value: path, allowed: closestPaths(path, out.map((f) => `steps.${stepId}.${f.path}`)) });
        }
      } else if (!trigger || !isKnownValue(fields, path)) {
        const earlierSteps = def.steps.slice(0, i).map((s) => `steps.${s.id}`);
        issues.push({ path: at, code: "unknown_value", value: path, allowed: closestPaths(path, [...fields.map((f) => f.path), ...earlierSteps]) });
      }
    }
  });
  return { definition: def, issues };
}

/** Same as `ruleDefinitionSchema.parse` for stored rules – the structure only. */
export function parseDefinition(raw: unknown): RuleDefinition {
  return ruleDefinitionSchema.parse(raw);
}

/** Actions of `env` a rule may add now (the editor's list). */
export const usableActions = (env: RuleEnv) => env.actions.filter((a) => !a.unavailable);

/** JSON Schema of the public format – published for API clients and AI assistants. */
export const ruleDefinitionJsonSchema = () => z.toJSONSchema(ruleDefinitionSchema, { io: "input" });

