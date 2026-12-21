/**
 * Presets of the editor and one-line rule summaries. The mechanism is shared; the preset DATA is each app's (its
 * events, resources, roles): pass them in.
 *
 * - trigger presets: friendly names for "when"s that need several events and a condition (a rule keeps no reference
 *   to a preset – it is just its events + conditions; `presetOf` recognises it again);
 * - rule presets: whole rules (schedule / button) whose steps depend on the actions available.
 */
import { relativeDays, triggerEvents, WEEKDAYS, type Condition, type RuleDefinition, type ScheduleTrigger, type Step, type Trigger } from "../../automations";
import type { AutomationTexts } from "./messages";

export interface TriggerPreset {
  id: string;
  title: string;
  description: string;
  events: string[];
  conditions: Condition[];
}

export interface RulePreset {
  id: string;
  title: string;
  description: string;
  name: string;
  trigger: Trigger;
  conditions: Condition[];
  steps(actions: readonly string[]): Step[];
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The preset a rule's events + conditions came from (all of the preset's conditions present), if any. */
export function presetOf(presets: readonly TriggerPreset[], events: readonly string[], conditions: readonly Condition[]): TriggerPreset | null {
  return presets.find((p) => sameSet(p.events, events) && p.conditions.every((pc) => conditions.some((c) => c.path === pc.path && c.op === pc.op && c.value === pc.value))) ?? null;
}

const hourText = (at: string) => at.replace(/^0(\d)/, "$1");

function recurrenceText(texts: AutomationTexts, r: ScheduleTrigger["repeat"]): string {
  const s = texts.summary;
  if (r.every === "day") return s.daily;
  if (r.every === "month") return r.day === "last" ? s.monthLast : r.day === 1 ? s.monthFirst : s.monthDay(r.day);
  const days = WEEKDAYS.filter((d) => r.days.includes(d));
  if (days.length === 7) return s.daily;
  if (days.length === 5 && !days.includes("sat") && !days.includes("sun")) return s.workdays;
  if (days.length === 1) return s.weekly[days[0]!] ?? days[0]!;
  return s.weekdays(days.map((d) => s.weekdaysShort[d] ?? d).join(", "));
}

/** "Codziennie o 8:00 – rezerwacje na dziś", "W każdy poniedziałek o 7:00". */
export function scheduleSummary(texts: AutomationTexts, t: ScheduleTrigger): string {
  const head = `${recurrenceText(texts, t.repeat)} ${texts.summary.at(hourText(t.at))}`;
  if (!t.forEach) return head;
  const what = texts.summary.resources[t.forEach.resource] ?? t.forEach.resource;
  const dateFilter = t.forEach.where.find((c) => c.op === "eq" && relativeDays(c.value) !== null);
  const day = dateFilter ? relativeDays(dateFilter.value) : null;
  return `${head} – ${what}${day !== null ? ` ${texts.summary.day(day)}` : ""}`;
}

/** One line for any rule: a trigger preset / the events' titles, the schedule, or "Przycisk „…” przy …". */
export function ruleSummary(texts: AutomationTexts, def: Pick<RuleDefinition, "trigger" | "conditions">, titleOf: (event: string) => string, presets: readonly TriggerPreset[] = []): string {
  const t = def.trigger;
  if (t.kind === "schedule") return scheduleSummary(texts, t);
  if (t.kind === "button") return texts.summary.button(t.label, texts.summary.buttonWhere[t.resource] ?? t.resource);
  const events = triggerEvents(def);
  return presetOf(presets, events, def.conditions)?.title ?? events.map(titleOf).join(texts.summary.or);
}
