/**
 * Display formatting for the panel: every time in Europe/Warsaw (DST-aware via date-fns-tz), numbers with Polish
 * grouping. Storage and URLs stay UTC.
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

export const PANEL_TIME_ZONE = "Europe/Warsaw";

/** `13.12.2026, 14:05:09` in Warsaw time. */
export function formatDateTime(at: Date): string {
  return formatInTimeZone(at, PANEL_TIME_ZONE, "dd.MM.yyyy, HH:mm:ss");
}

/** `13.12.2026, 14:05` in Warsaw time. */
export function formatDateTimeShort(at: Date): string {
  return formatInTimeZone(at, PANEL_TIME_ZONE, "dd.MM.yyyy, HH:mm");
}

/** `14:00` in Warsaw time. */
export function formatHour(at: Date): string {
  return formatInTimeZone(at, PANEL_TIME_ZONE, "HH:mm");
}

/** Value for `<input type="datetime-local">` (Warsaw wall time). */
export function toLocalInput(at: Date): string {
  return formatInTimeZone(at, PANEL_TIME_ZONE, "yyyy-MM-dd'T'HH:mm");
}

/** A `datetime-local` value read as Warsaw wall time → UTC instant; null when empty or malformed. */
export function fromLocalInput(value: string | undefined | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const at = fromZonedTime(value, PANEL_TIME_ZONE);
  return Number.isNaN(at.getTime()) ? null : at;
}

const numberFormat = new Intl.NumberFormat("pl-PL");

export function formatNumber(n: number): string {
  return numberFormat.format(n);
}
