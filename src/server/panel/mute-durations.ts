/** Mute durations offered in the panel (decision: 1 h, 24 h, 7 days, permanent). */
export const MUTE_DURATIONS = ["1h", "24h", "7d", "forever"] as const;
export type MuteDuration = (typeof MUTE_DURATIONS)[number];

const MUTE_MS: Record<MuteDuration, number | null> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  forever: null,
};

/** End of a mute started at `now`; null = until removed. */
export function muteUntil(duration: MuteDuration, now: Date): Date | null {
  const ms = MUTE_MS[duration];
  return ms === null ? null : new Date(now.getTime() + ms);
}
