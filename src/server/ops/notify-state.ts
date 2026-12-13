/**
 * Is notification working? Shared by `GET /api/health` (`notify`) and the banner on „Przegląd”. Two problems:
 * - `stale`: an open or acknowledged alert without an active mute has had a severity above `notifiedSeverity`
 *   (null = nothing sent) for more than {@link NOTIFY_STALE_MS} – its e-mail/SMS did not go out (SMTP or SMSAPI
 *   down or misconfigured, every delivery failed, the worker is not running);
 * - `noEmailRecipient`: no recipient has `emailAll` and an address, so alerts reach nobody by e-mail.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { alerts, mutes, recipients } from "@/db/schema";

export const NOTIFY_STALE_MS = 15 * 60_000;

export interface NotifyState {
  /** Ids of alerts left unnotified for more than {@link NOTIFY_STALE_MS} (newest 50). */
  staleAlertIds: string[];
  noEmailRecipient: boolean;
}

export function notifyFailing(state: NotifyState): boolean {
  return state.staleAlertIds.length > 0 || state.noEmailRecipient;
}

export async function staleUnnotifiedAlerts(now: Date): Promise<string[]> {
  const cutoff = new Date(now.getTime() - NOTIFY_STALE_MS);
  const rows = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(
      and(
        inArray(alerts.state, ["open", "acknowledged"]),
        // Enum order = severity order; text notifiedSeverity cast to the enum.
        or(isNull(alerts.notifiedSeverity), sql`${alerts.severity} > ${alerts.notifiedSeverity}::severity`),
        lt(alerts.notifyPendingSince, cutoff),
        notExists(
          db
            .select({ one: sql`1` })
            .from(mutes)
            .where(
              and(
                eq(mutes.ruleId, alerts.ruleId),
                eq(mutes.groupKey, alerts.groupKey),
                or(isNull(mutes.until), gt(mutes.until, now)),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(alerts.notifyPendingSince))
    .limit(50);
  return rows.map((r) => r.id);
}

export async function hasEmailRecipient(): Promise<boolean> {
  const n = await db.$count(recipients, and(eq(recipients.emailAll, true), isNotNull(recipients.email), ne(recipients.email, "")));
  return n > 0;
}

export async function loadNotifyState(now: Date): Promise<NotifyState> {
  const [staleAlertIds, email] = await Promise.all([staleUnnotifiedAlerts(now), hasEmailRecipient()]);
  return { staleAlertIds, noEmailRecipient: !email };
}
