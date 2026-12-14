/**
 * `alerts.notify { alertId }`: e-mail to every recipient with `emailAll`, and – only for `critical` alerts – an SMS
 * to every recipient with `smsCritical`. Idempotent: the handler re-reads the alert and sends only when its severity
 * is above `notifiedSeverity` (null = nothing sent yet), so a duplicate or late job does nothing.
 *
 * Outcome rules (controller rulings R14/R15):
 * - closed alerts and alerts with an active mute are not notified;
 * - every (recipient, channel) of the current severity is a row in `alert_deliveries`, claimed before sending: a row
 *   that is `sent` or `failed_permanent` is never sent again, a claimed (`sending`) row is skipped by concurrent jobs;
 * - permanent failures (bad number, bad SMSAPI token, SMTP 5xx / AppMailer 4xx, channel not configured) are logged and do not block
 *   the other deliveries; a missing public URL sends nothing and is not retried (`not_configured`) – the worker
 *   checks the notification settings at start (src/server/notify/config.ts);
 * - a retryable failure (SMSAPI 5xx/429/timeout, SMTP 4xx / AppMailer 409/429/5xx, connection, unknown errors) leaves its row
 *   `failed_retryable` and makes the job throw, so pg-boss retries – only that delivery. SMS also carry
 *   `idx` + `check_idx`, so SMSAPI rejects a resend of one that went out unnoticed (counted as delivered);
 * - `notifiedSeverity` is set when every delivery of that severity is final (`sent` / `failed_permanent`) and at
 *   least one is `sent` – or when there is no recipient at all (logged as a warning).
 *
 * Logs name recipients by id only – never an e-mail address, a phone number, the SMSAPI token or e-mail credentials.
 */
import { and, eq, gt, inArray, isNull, lt, notExists, or, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db } from "@/db/client";
import { alertDeliveries, alerts, mutes, recipients, type DeliveryChannel, type DeliveryStatus } from "@/db/schema";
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
  /** Defaults to the e-mail transport from the environment. */
  email?: EmailTransport;
  /** Defaults to the SMSAPI client from the environment. */
  sms?: SmsSender;
  /** Panel base URL; defaults to {@link publicUrl}. */
  publicUrl?: string;
}

export type NotifyStatus =
  | "sent"
  | "no_recipients"
  | "failed"
  | "in_progress"
  | "already_notified"
  | "closed"
  | "muted"
  | "missing"
  /** No public URL for the links: nothing sent, the job does not retry (the sweep re-enqueues every run). */
  | "not_configured";

export interface NotifyResult {
  status: NotifyStatus;
  /** Messages delivered in this run. */
  emails: number;
  sms: number;
}

/** `CYBERWORKS_PUBLIC_URL` (falls back to `APP_URL`), without a trailing slash. */
export function publicUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.CYBERWORKS_PUBLIC_URL?.trim() || env.APP_URL?.trim() || "").replace(/\/+$/, "");
  if (!url) throw new Error("CYBERWORKS_PUBLIC_URL is not set");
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
 * `CyberWorks: <title>. <url>` in pure GSM-7 within one SMS (160 septets): the title is transliterated and, when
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

function alertEmail(alert: Alert, url: string, linkBase: string) {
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
  return { subject: t.notify.alertEmail.subject({ severity, title }), text, html: textToHtml(text, linkBase) };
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

/** A claimed delivery left in `sending` this long (a crashed job) may be claimed again. */
export const STALE_SENDING_MS = 10 * 60_000;

type Target = { recipientId: string; channel: DeliveryChannel; send: () => Promise<void> };

/**
 * Claims the ledger row of one delivery: inserts it as `sending`, or takes over a row in `failed_retryable` (or a
 * `sending` row older than {@link STALE_SENDING_MS}). False = another job owns it or it is final – skip.
 */
async function claim(alert: Alert, recipientId: string, channel: DeliveryChannel, now: Date): Promise<boolean> {
  const stale = new Date(now.getTime() - STALE_SENDING_MS);
  const rows = await db
    .insert(alertDeliveries)
    .values({ alertId: alert.id, severity: alert.severity, recipientId, channel, status: "sending", attempts: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: [alertDeliveries.alertId, alertDeliveries.severity, alertDeliveries.recipientId, alertDeliveries.channel],
      set: { status: "sending", attempts: sql`${alertDeliveries.attempts} + 1`, updatedAt: now },
      setWhere: or(
        eq(alertDeliveries.status, "failed_retryable"),
        and(eq(alertDeliveries.status, "sending"), lt(alertDeliveries.updatedAt, stale)),
      ),
    })
    .returning({ status: alertDeliveries.status });
  return rows.length > 0;
}

async function settle(alert: Alert, recipientId: string, channel: DeliveryChannel, status: DeliveryStatus, now: Date) {
  await db
    .update(alertDeliveries)
    .set({ status, updatedAt: now })
    .where(
      and(
        eq(alertDeliveries.alertId, alert.id),
        eq(alertDeliveries.severity, alert.severity),
        eq(alertDeliveries.recipientId, recipientId),
        eq(alertDeliveries.channel, channel),
      ),
    );
}

/**
 * Handler of `alerts.notify`. Every (recipient, channel) of the alert's current severity goes through the delivery
 * ledger (`alert_deliveries`, ruling R15), so each message is sent at most once however often the job is retried
 * or re-enqueued, and two concurrent jobs never send the same message. Throws (pg-boss retries) only while some
 * delivery is `failed_retryable`; only that delivery is attempted again.
 */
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
  if (alert.severity === "critical" && smsTo.length === 0) {
    console.warn(`[notify] alert ${alert.id} is critical but no recipient gets SMS (smsCritical with a phone)`);
  }
  if (emailTo.length + smsTo.length === 0) {
    console.warn(`[notify] alert ${alert.id} (${alert.severity}) has no recipients – nothing sent, marked notified`);
    await markNotified(alert.id, alert.severity);
    return { ...result, status: "no_recipients" };
  }

  let base: string;
  try {
    base = deps.publicUrl ?? publicUrl();
  } catch (err) {
    // A configuration error, not a transient one: throwing would make pg-boss retry it for nothing. Health reports
    // `notify: fail` once the alert waits longer than 15 minutes; the worker refuses to start without it.
    console.error(`[notify] alert ${alert.id}: ${describe(err)} – nothing sent`);
    return { ...result, status: "not_configured" };
  }
  const url = alertUrl(base, alert.id);
  const targets: Target[] = [];
  if (emailTo.length > 0) {
    const message = alertEmail(alert, url, base);
    for (const r of emailTo) {
      targets.push({
        recipientId: r.id,
        channel: "email",
        send: async () => {
          // Resolved per send: a missing e-mail config is a permanent failure of this delivery.
          const transport = deps.email ?? getEmailTransport();
          await transport.send({
            from: mailFrom(),
            to: { name: r.name, address: r.email! },
            ...message,
            // One mail per (alert, severity, recipient) – the same unit as its `alert_deliveries` row.
            idempotencyKey: `cyberworks:alert:${alert.id}:${alert.severity}:${r.id}`,
          });
          result.emails += 1;
        },
      });
    }
  }
  if (smsTo.length > 0) {
    const text = buildSmsText(alert.title, url);
    for (const r of smsTo) {
      targets.push({
        recipientId: r.id,
        channel: "sms",
        send: async () => {
          const sender = deps.sms ?? getSmsSender();
          try {
            await sender.sendSms({ to: r.phone!, message: text, from: smsSenderName(), idx: smsIdx(alert.id, r.id) });
          } catch (err) {
            // SMSAPI already has this idx: delivered by an attempt whose outcome was lost.
            if (!(err instanceof SmsApiDuplicateError)) throw err;
          }
          result.sms += 1;
        },
      });
    }
  }

  let retryable: unknown = null;
  for (const target of targets) {
    if (!(await claim(alert, target.recipientId, target.channel, now))) continue;
    try {
      await target.send();
      await settle(alert, target.recipientId, target.channel, "sent", now);
    } catch (err) {
      const again = isRetryable(err);
      console.warn(
        `[notify] alert ${alert.id}: ${target.channel} to recipient ${target.recipientId} failed ` +
          `(${again ? "retryable" : "permanent"}): ${describe(err)}`,
      );
      await settle(alert, target.recipientId, target.channel, again ? "failed_retryable" : "failed_permanent", now);
      if (again) retryable ??= err;
    }
  }

  // Outcome over the whole ledger of this severity (other jobs' deliveries included).
  const ledger = await db
    .select()
    .from(alertDeliveries)
    .where(and(eq(alertDeliveries.alertId, alert.id), eq(alertDeliveries.severity, alert.severity)));
  const statusOf = new Map(ledger.map((row) => [`${row.recipientId}/${row.channel}`, row.status]));
  const statuses = targets.map((tg) => statusOf.get(`${tg.recipientId}/${tg.channel}`));
  if (statuses.includes("failed_retryable")) throw retryable ?? new Error(`alert ${alert.id}: deliveries pending retry`);
  if (statuses.some((st) => st === "sending" || st === undefined)) return { ...result, status: "in_progress" };
  if (!statuses.includes("sent")) {
    console.warn(`[notify] alert ${alert.id}: every delivery failed permanently (${alert.severity})`);
    return { ...result, status: "failed" };
  }
  await markNotified(alert.id, alert.severity);
  return result;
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
