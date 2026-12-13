/**
 * `alerts.notify { alertId }`: e-mail to every recipient with `emailAll`, and – only for `critical` alerts – an SMS
 * to every recipient with `smsCritical`. Idempotent: the handler re-reads the alert and sends only when its severity
 * is above `notifiedSeverity` (null = nothing sent yet), so a duplicate or late job does nothing.
 *
 * Outcome rules (controller rulings):
 * - closed alerts and alerts with an active mute are not notified;
 * - `notifiedSeverity` is set only when at least one channel delivered for that severity (or there is nobody to
 *   send to) and no retryable failure is pending;
 * - permanent failures (bad number, bad SMSAPI token, SMTP 5xx, channel not configured) are logged and do not block
 *   the other channel;
 * - a retryable failure (SMSAPI 5xx/429/timeout, SMTP 4xx/connection) makes the job throw after every recipient was
 *   tried, so pg-boss retries it (retryLimit 5, backoff). An SMS carries `idx` = alert + recipient with
 *   `check_idx`, so on a retry SMSAPI rejects one already sent as a duplicate (counted as delivered) instead of
 *   sending it twice. An e-mail that went through may be sent again on such a retry – one extra e-mail is the
 *   accepted price for never losing a critical SMS.
 *
 * Logs name recipients by id only – never an e-mail address, a phone number, the SMSAPI token or SMTP credentials.
 */
import { and, eq, gt, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db } from "@/db/client";
import { alerts, mutes, recipients } from "@/db/schema";
import { t } from "@/i18n";
import { severityRank, type Alert, type AlertId } from "@/server/alerts/service";
import { SEVERITIES } from "@/server/ingest/contract";
import { BUSINESS_TIME_ZONE } from "@/server/rules/defs/admin-granted";
import { EmailTransportError, getEmailTransport, mailFrom, textToHtml, type EmailTransport } from "./email";
import {
  GSM7_SINGLE_SMS,
  SmsApiDuplicateError,
  SmsApiError,
  getSmsSender,
  gsm7Length,
  smsSenderName,
  toGsm7,
  truncateGsm7,
  type SmsSender,
} from "./sms";

export interface NotifyDeps {
  now?: Date;
  /** Defaults to the SMTP transport from the environment. */
  email?: EmailTransport;
  /** Defaults to the SMSAPI client from the environment. */
  sms?: SmsSender;
  /** Panel base URL; defaults to {@link publicUrl}. */
  publicUrl?: string;
}

export type NotifyStatus = "sent" | "no_recipients" | "failed" | "already_notified" | "closed" | "muted" | "missing";

export interface NotifyResult {
  status: NotifyStatus;
  /** Messages delivered in this run. */
  emails: number;
  sms: number;
}

/** `WATCHWORKS_PUBLIC_URL` (falls back to `APP_URL`), without a trailing slash. */
export function publicUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.WATCHWORKS_PUBLIC_URL?.trim() || env.APP_URL?.trim() || "").replace(/\/+$/, "");
  if (!url) throw new Error("WATCHWORKS_PUBLIC_URL is not set");
  return url;
}

export function alertUrl(base: string, alertId: AlertId): string {
  return `${base}/alarmy/${alertId}`;
}

/** Date and time in Warsaw for messages, e.g. `10.05.2027, 11:29`. */
export function formatLocal(at: Date): string {
  return formatInTimeZone(at, BUSINESS_TIME_ZONE, "dd.MM.yyyy, HH:mm");
}

/** One line: no line breaks or runs of whitespace (subjects must not carry line breaks). */
function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * `WatchWorks: <title>. <url>` in pure GSM-7 within one SMS (160 septets): the title is transliterated and, when
 * needed, shortened with `...`; the URL is never cut.
 */
export function buildSmsText(title: string, url: string): string {
  const { prefix, separator } = t.notify.sms;
  const head = toGsm7(prefix);
  const sep = toGsm7(separator);
  const budget = GSM7_SINGLE_SMS - gsm7Length(head) - gsm7Length(sep) - gsm7Length(url);
  const body = truncateGsm7(toGsm7(oneLine(title)), Math.max(0, budget));
  // No double full stop after a title that ends with one (or with the `...` of a cut title).
  return head + body + (body.endsWith(".") ? " " : sep) + url;
}

/** SMSAPI `idx` (`[0-9a-zA-Z]`): one SMS per alert and recipient; `check_idx` makes a retry a no-op. */
function smsIdx(alertId: AlertId, recipientId: string): string {
  return `${alertId}${recipientId}`.replace(/-/g, "");
}

function alertEmail(alert: Alert, url: string) {
  const severity = t.notify.severity[alert.severity];
  const title = oneLine(alert.title);
  const text = t.notify.alertEmail.body({
    title,
    severity,
    state: t.notify.state[alert.state],
    reason: alert.reason,
    firstSeen: formatLocal(alert.firstSeenAt),
    lastSeen: formatLocal(alert.lastSeenAt),
    eventCount: alert.eventCount,
    url,
  });
  return { subject: t.notify.alertEmail.subject({ severity, title }), text, html: textToHtml(text) };
}

async function hasActiveMute(alert: Alert, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: mutes.id })
    .from(mutes)
    .where(
      and(
        eq(mutes.ruleId, alert.ruleId),
        eq(mutes.groupKey, alert.groupKey),
        or(isNull(mutes.until), gt(mutes.until, now)),
      ),
    )
    .limit(1);
  return row !== undefined;
}

function isRetryable(err: unknown): boolean {
  if (err instanceof SmsApiError || err instanceof EmailTransportError) return err.retryable;
  // Unknown failures (e.g. a bug, a lost connection inside a client) – let pg-boss try again.
  return true;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Handler of `alerts.notify`. Throws when a retryable failure needs pg-boss to run the job again. */
export async function notifyAlert(alertId: AlertId, deps: NotifyDeps = {}): Promise<NotifyResult> {
  const now = deps.now ?? new Date();
  const result: NotifyResult = { status: "sent", emails: 0, sms: 0 };
  const [alert] = await db.select().from(alerts).where(eq(alerts.id, alertId));
  if (!alert) return { ...result, status: "missing" };
  if (alert.state === "closed") return { ...result, status: "closed" };
  if (severityRank(alert.severity) <= severityRank(alert.notifiedSeverity)) {
    return { ...result, status: "already_notified" };
  }
  if (await hasActiveMute(alert, now)) return { ...result, status: "muted" };

  const all = await db.select().from(recipients);
  const emailTo = all.filter((r) => r.emailAll && r.email);
  const smsTo = alert.severity === "critical" ? all.filter((r) => r.smsCritical && r.phone) : [];

  let retryable: unknown = null;
  let attempted = 0;
  const fail = (channel: string, recipientId: string, err: unknown) => {
    const again = isRetryable(err);
    console.warn(
      `[notify] alert ${alert.id}: ${channel} to recipient ${recipientId} failed (${again ? "retryable" : "permanent"}): ${describe(err)}`,
    );
    if (again) retryable ??= err;
  };

  if (emailTo.length + smsTo.length > 0) {
    const url = alertUrl(deps.publicUrl ?? publicUrl(), alert.id);

    if (emailTo.length > 0) {
      const message = alertEmail(alert, url);
      let transport: EmailTransport | null = null;
      try {
        transport = deps.email ?? getEmailTransport();
      } catch (err) {
        fail("e-mail", "*", err);
      }
      for (const r of emailTo) {
        attempted += 1;
        if (!transport) continue;
        try {
          await transport.send({ from: mailFrom(), to: { name: r.name, address: r.email! }, ...message });
          result.emails += 1;
        } catch (err) {
          fail("e-mail", r.id, err);
        }
      }
    }

    if (smsTo.length > 0) {
      const text = buildSmsText(alert.title, url);
      let sender: SmsSender | null = null;
      try {
        sender = deps.sms ?? getSmsSender();
      } catch (err) {
        fail("SMS", "*", err);
      }
      for (const r of smsTo) {
        attempted += 1;
        if (!sender) continue;
        try {
          await sender.sendSms({ to: r.phone!, message: text, from: smsSenderName(), idx: smsIdx(alert.id, r.id) });
          result.sms += 1;
        } catch (err) {
          if (err instanceof SmsApiDuplicateError) {
            result.sms += 1; // Already delivered by an earlier attempt of this job.
            continue;
          }
          fail("SMS", r.id, err);
        }
      }
    }
  }

  if (retryable) throw retryable;
  const delivered = result.emails + result.sms;
  if (attempted > 0 && delivered === 0) {
    console.warn(`[notify] alert ${alert.id}: no channel delivered (${alert.severity}); the sweep will try again`);
    return { ...result, status: "failed" };
  }
  await markNotified(alert.id, alert.severity);
  return { ...result, status: attempted === 0 ? "no_recipients" : "sent" };
}

/** Raises `notifiedSeverity` to `severity`, never lowers it (a concurrent job may have notified a higher one). */
async function markNotified(alertId: AlertId, severity: Alert["severity"]): Promise<void> {
  const lower = SEVERITIES.slice(0, SEVERITIES.indexOf(severity));
  await db
    .update(alerts)
    .set({ notifiedSeverity: severity })
    .where(
      and(
        eq(alerts.id, alertId),
        lower.length > 0
          ? or(isNull(alerts.notifiedSeverity), inArray(alerts.notifiedSeverity, lower))
          : isNull(alerts.notifiedSeverity),
      ),
    );
}

export interface SweepResult {
  enqueued: number;
  failed: number;
}

/**
 * Lost-enqueue sweep (ruling R14), run after every `rules.run`: enqueues `alerts.notify` for every open or
 * acknowledged alert without an active mute whose severity is above `notifiedSeverity`. Re-enqueuing an alert whose
 * job is still waiting is harmless (`singletonKey` = alert id) and the handler is idempotent.
 */
export async function sweepUnnotified(
  now: Date,
  enqueue: (alertId: AlertId) => Promise<void>,
): Promise<SweepResult> {
  const rows = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(
      and(
        inArray(alerts.state, ["open", "acknowledged"]),
        // Enum order = severity order; text notifiedSeverity cast to the enum.
        or(isNull(alerts.notifiedSeverity), sql`${alerts.severity} > ${alerts.notifiedSeverity}::severity`),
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
    );
  const result: SweepResult = { enqueued: 0, failed: 0 };
  for (const { id } of rows) {
    try {
      await enqueue(id);
      result.enqueued += 1;
    } catch (err) {
      result.failed += 1;
      console.error(`[notify] sweep: could not enqueue alert ${id}: ${describe(err)}`);
    }
  }
  return result;
}
