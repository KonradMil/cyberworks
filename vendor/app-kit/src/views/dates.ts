/**
 * Date filter values: an absolute local date `YYYY-MM-DD`, or a date RELATIVE to the day the view is opened –
 * `today`, `today+N`, `today-N` (N whole days, at most 3660). "Dzisiejsze przeglądy" saved today must show
 * tomorrow's bookings tomorrow, so editors offer relative dates by default.
 *
 * Pure calendar arithmetic on local dates (no time zones): the caller passes "today" in the company's zone.
 */

const ABSOLUTE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RELATIVE_RE = /^today(?:([+-])(\d{1,4}))?$/;
const MAX_OFFSET = 3660;

export function isAbsoluteDate(v: string): boolean {
  const m = ABSOLUTE_RE.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** Offset in days of a relative value, or null when `v` is not relative. */
export function relativeOffset(v: string): number | null {
  const m = RELATIVE_RE.exec(v);
  if (!m) return null;
  const n = m[2] ? Number(m[2]) : 0;
  if (n > MAX_OFFSET) return null;
  return m[1] === "-" ? -n : n;
}

export const isDateValue = (v: string) => isAbsoluteDate(v) || relativeOffset(v) !== null;

export function addDaysToDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const ms = (s: string) => {
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

/** Absolute date of a date value for the given local "today"; null when the value is not a date value. */
export function resolveDate(v: string, today: string): string | null {
  if (isAbsoluteDate(v)) return v;
  const off = relativeOffset(v);
  return off === null ? null : addDaysToDate(today, off);
}

/** The relative form of an absolute date (`2026-12-07` with today `2026-12-06` → `today+1`). */
export function toRelative(date: string, today: string): string {
  const n = daysBetween(today, date);
  if (Math.abs(n) > MAX_OFFSET) return date;
  return n === 0 ? "today" : n > 0 ? `today+${n}` : `today${n}`;
}
