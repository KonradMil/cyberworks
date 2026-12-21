/**
 * Schedule triggers: wall-clock time in the company's time zone, recurrence, relative dates and object selections.
 * Pure – the zone arithmetic uses `Intl` (the platform's IANA time zone database, DST-aware); there is no manual
 * shifting by hours anywhere.
 *
 * Wall time → instant (`zonedInstant`), the same policy as Temporal's `disambiguation: "compatible"`:
 * - a time that does not exist (spring forward, Europe/Warsaw last Sunday of March 02:00 → 03:00): 02:30 is read with
 *   the offset in force BEFORE the jump, i.e. it fires at 03:30 local (= 01:30Z) – the same moment "02:30 winter
 *   time" would have been; a rule at 02:00 fires at 03:00;
 * - a time that exists twice (fall back, last Sunday of October 03:00 → 02:00): the FIRST occurrence (summer time);
 *   the second one is never a planned instant, so the rule fires once that night.
 *
 * Recurrence: every day; on chosen weekdays; monthly on day 1–31 or `"last"` – a day the month does not have (31 in
 * April, 29–31 in February) means the month's last day, so "the 31st" fires on every month's last day, once.
 *
 * Relative dates (selection filters): `today`, `today+N`, `today-N` (N whole days, 0–366) – the notation of saved
 * views. They resolve against the PLANNED instant's local date (a late catch-up still selects the planned day).
 */
import { evaluateCondition } from "./conditions";
import type { Condition, Scalar } from "./definition";
import { lookup } from "./template";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** `HH:MM`, 24-hour. */
export const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const RELATIVE_DATE_RE = /^today(?:([+-])(\d{1,3}))?$/;
export const MAX_RELATIVE_DAYS = 366;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export type Repeat = { every: "day" } | { every: "week"; days: Weekday[] } | { every: "month"; day: number | "last" };

export interface ScheduleSpec {
  /** `HH:MM` local time of the company. */
  at: string;
  repeat: Repeat;
}

// --- zones -------------------------------------------------------------------------------------------------------

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

export interface LocalParts {
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:MM` */
  time: string;
  weekday: Weekday;
}

/** The local calendar date, time and weekday of an instant in `timeZone`. */
export function localParts(instant: Date, timeZone: string): LocalParts {
  const p = Object.fromEntries(partsFormat(timeZone).formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    weekday: String(p.weekday).toLowerCase().slice(0, 3) as Weekday,
  };
}

/** UTC offset of `timeZone` at `ms` (milliseconds to add to UTC to get the wall time). */
function offsetAt(ms: number, timeZone: string): number {
  const p = Object.fromEntries(partsFormat(timeZone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return wall - Math.floor(ms / 1000) * 1000;
}

/** The instant of local `date` + `time` in `timeZone` (see the module comment for gaps and repeated hours). */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetAt(wall - 86_400_000, timeZone);
  const after = offsetAt(wall + 86_400_000, timeZone);
  const candidates = [...new Set([before, after])]
    .map((o) => wall - o)
    .filter((t) => offsetAt(t, timeZone) === wall - t)
    .sort((a, b) => a - b);
  // Existing once or twice: the earliest. In a gap: with the offset before the transition.
  return new Date(candidates[0] ?? wall - before);
}

// --- calendar ----------------------------------------------------------------------------------------------------

export function isCalendarDate(v: string): boolean {
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7]!;
}

/** Whether the recurrence fires on local `date`. */
export function firesOn(repeat: Repeat, date: string): boolean {
  switch (repeat.every) {
    case "day":
      return true;
    case "week":
      return repeat.days.includes(weekdayOf(date));
    case "month": {
      const [y, m, d] = date.split("-").map(Number) as [number, number, number];
      const last = daysInMonth(y, m);
      return repeat.day === "last" ? d === last : d === Math.min(repeat.day, last);
    }
  }
}

/** Longest gap between two firings (a monthly rule on the 31st after a short month) plus slack. */
const SEARCH_DAYS = 70;

/** The first planned instant strictly after `after`; null only for a recurrence that never fires (no weekdays). */
export function nextFireTime(spec: ScheduleSpec, after: Date, timeZone: string): Date | null {
  let date = addDays(localParts(after, timeZone).date, -1);
  for (let i = 0; i < SEARCH_DAYS; i++, date = addDays(date, 1)) {
    if (!firesOn(spec.repeat, date)) continue;
    const t = zonedInstant(date, spec.at, timeZone);
    if (t.getTime() > after.getTime()) return t;
  }
  return null;
}

/**
 * Catch-up: from a planned instant that is due (`planned` ≤ `now`), the LATEST planned instant not after `now`, how
 * many earlier ones were missed (`skipped`) and the last of those. Bounded (at most 1000 steps – about three years of
 * a daily rule; older ones are not counted).
 */
export function latestDue(spec: ScheduleSpec, planned: Date, now: Date, timeZone: string): { planned: Date; skipped: number; lastSkipped: Date | null } {
  let p = planned;
  let lastSkipped: Date | null = null;
  let skipped = 0;
  for (let i = 0; i < 1000; i++) {
    const n = nextFireTime(spec, p, timeZone);
    if (!n || n.getTime() > now.getTime()) break;
    lastSkipped = p;
    p = n;
    skipped++;
  }
  return { planned: p, skipped, lastSkipped };
}

/** `schedule.*` placeholders of one firing. */
export function scheduleScope(planned: Date, timeZone: string): Record<string, unknown> {
  const l = localParts(planned, timeZone);
  return { plannedAt: planned.toISOString(), date: l.date, time: l.time, weekday: l.weekday };
}

// --- relative dates and selections -------------------------------------------------------------------------------

/** Offset in days of `today`, `today+N`, `today-N`; null when `v` is not relative. */
export function relativeDays(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = RELATIVE_DATE_RE.exec(v);
  if (!m) return null;
  const n = m[2] ? Number(m[2]) : 0;
  if (n > MAX_RELATIVE_DAYS) return null;
  return m[1] === "-" ? -n : n;
}

/** An operand of a date / instant filter: a calendar date, an instant or a relative date. */
export const isDateOperand = (v: unknown) => typeof v === "string" && (isCalendarDate(v) || INSTANT_RE.test(v) || relativeDays(v) !== null);

export interface SelectionContext {
  /** Local date the relative dates resolve against (the planned instant's date). */
  today: string;
  timeZone: string;
}

const resolveOperand = (v: Scalar, ctx: SelectionContext): Scalar => {
  const off = relativeDays(v);
  return off === null ? v : addDays(ctx.today, off);
};

function localDateOf(v: unknown, timeZone: string): string | null {
  if (typeof v !== "string") return null;
  if (isCalendarDate(v)) return v;
  if (!INSTANT_RE.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : localParts(new Date(t), timeZone).date;
}

/**
 * One selection filter on an object. Like a rule condition, with dates read as the company reads them: when the
 * operand is a calendar date (absolute or relative), an instant field is compared by its LOCAL date – `eq today` =
 * "during today in Warsaw", `lt today+7` = "before the day in a week", `in [today, today+1]` = "today or tomorrow".
 * Everything else is exactly `evaluateCondition`.
 */
export function selectionFilterHolds(c: Condition, object: Record<string, unknown>, ctx: SelectionContext): boolean {
  const scope = { object };
  const operands = c.value === undefined ? [] : Array.isArray(c.value) ? c.value : [c.value];
  const resolved = operands.map((o) => resolveOperand(o, ctx));
  const dateOperands = resolved.length > 0 && resolved.every((o) => typeof o === "string" && isCalendarDate(o));
  const actual = lookup(scope, c.path);
  const actualDate = dateOperands && !Array.isArray(actual) ? localDateOf(actual, ctx.timeZone) : null;
  if (dateOperands && actualDate !== null && c.op !== "empty" && c.op !== "filled") {
    const ds = resolved as string[];
    switch (c.op) {
      case "eq":
        return actualDate === ds[0];
      case "neq":
        return actualDate !== ds[0];
      case "in":
        return ds.includes(actualDate);
      case "gt":
        return actualDate > ds[0]!;
      case "lt":
        return actualDate < ds[0]!;
    }
  }
  const value = Array.isArray(c.value) ? resolved : resolved[0];
  return evaluateCondition({ ...c, ...(c.value === undefined ? {} : { value }) } as Condition, scope);
}

export function selectionMatches(where: readonly Condition[], object: Record<string, unknown>, ctx: SelectionContext): boolean {
  return where.every((c) => selectionFilterHolds(c, object, ctx));
}

/** Absolute local dates the filters on `path` pin the selection to (for a host's range pre-filter); null = any. */
export function selectionDateRange(where: readonly Condition[], path: string, ctx: SelectionContext): { from: string | null; to: string | null } | null {
  let from: string | null = null;
  let to: string | null = null;
  let constrained = false;
  for (const c of where) {
    if (c.path !== path || c.value === undefined) continue;
    const vals = (Array.isArray(c.value) ? c.value : [c.value]).map((o) => resolveOperand(o, ctx));
    if (!vals.every((v) => typeof v === "string" && isCalendarDate(v))) continue;
    const ds = (vals as string[]).slice().sort();
    const lo = c.op === "gt" ? addDays(ds[0]!, 1) : c.op === "eq" || c.op === "in" ? ds[0]! : null;
    const hi = c.op === "lt" ? addDays(ds[0]!, -1) : c.op === "eq" || c.op === "in" ? ds[ds.length - 1]! : null;
    if (lo && (!from || lo > from)) from = lo;
    if (hi && (!to || hi < to)) to = hi;
    constrained = constrained || lo !== null || hi !== null;
  }
  return constrained ? { from, to } : null;
}
