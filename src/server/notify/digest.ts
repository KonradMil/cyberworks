/**
 * `digest.send` – the morning digest, scheduled `0 7 * * *` in `Europe/Warsaw` (pg-boss evaluates the cron in that
 * zone). One e-mail per recipient with `digest` (and an address): open alerts, alerts first seen in the period,
 * silent sources and the top 5 IPs by 4xx responses in the period.
 *
 * The period runs from the previous digest's local 07:00 to this one's local 07:00, computed with date-fns-tz – so it
 * is 25 h on the last Sunday of October and 23 h on the last Sunday of March, never a fixed 24 h or a fixed offset.
 * A run that starts late (worker restarted at 09:40) still reports the period ending at today's 07:00.
 */
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db } from "@/db/client";
import { alerts, recipients, ruleSettings, sources, trafficTopIps } from "@/db/schema";
import { t } from "@/i18n";
import { BUSINESS_TIME_ZONE } from "@/server/rules/defs/admin-granted";
import { sourceSilent } from "@/server/rules/defs/source-silent";
import { resolveParams } from "@/server/rules/registry";
import { INTERNAL_SOURCE_NAME } from "@/server/sources/service";
import { alertUrl, formatLocal, publicUrl } from "./alerts";
import { EmailTransportError, getEmailTransport, mailFrom, textToHtml, type EmailTransport } from "./email";

/** Local hour of the digest (cron `DIGEST_CRON` in `DIGEST_TZ`, src/jobs/definitions.ts). */
export const DIGEST_HOUR = 7;
/** Most alerts listed per section; the rest is summarised with a link to the panel. */
export const DIGEST_LIST_LIMIT = 50;
export const DIGEST_TOP_IPS = 5;

const at7 = (localDate: string) =>
  fromZonedTime(`${localDate}T${String(DIGEST_HOUR).padStart(2, "0")}:00:00`, BUSINESS_TIME_ZONE);

/** Calendar day before `yyyy-MM-dd` (pure date arithmetic, no time zone involved). */
function previousDay(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** The digest period for a run at `now`: [previous local 07:00, latest local 07:00 ≤ now). */
export function digestWindow(now: Date): { start: Date; end: Date } {
  let endDate = formatInTimeZone(now, BUSINESS_TIME_ZONE, "yyyy-MM-dd");
  if (now.getTime() < at7(endDate).getTime()) endDate = previousDay(endDate);
  return { start: at7(previousDay(endDate)), end: at7(endDate) };
}

export interface DigestDeps {
  now?: Date;
  email?: EmailTransport;
  publicUrl?: string;
}

export interface DigestResult {
  status: "sent" | "no_recipients" | "failed";
  emails: number;
}

type AlertRow = typeof alerts.$inferSelect;

async function loadDigest(now: Date, start: Date, end: Date) {
  const order = [desc(alerts.severity), desc(alerts.lastSeenAt)] as const;
  // Open at the end of the period: not closed now and already seen by then.
  const openWhere = and(ne(alerts.state, "closed"), lt(alerts.firstSeenAt, end));
  const newWhere = and(gte(alerts.firstSeenAt, start), lt(alerts.firstSeenAt, end));
  const [open, openCount, fresh, freshCount] = await Promise.all([
    db.select().from(alerts).where(openWhere).orderBy(...order).limit(DIGEST_LIST_LIMIT),
    db.$count(alerts, openWhere),
    db.select().from(alerts).where(newWhere).orderBy(...order).limit(DIGEST_LIST_LIMIT),
    db.$count(alerts, newWhere),
  ]);

  // Same test as the `source-silent` rule with its stored params (invalid ones fall back to the defaults, as in
  // the rules job), evaluated at send time.
  const [stored] = await db.select({ params: ruleSettings.params }).from(ruleSettings).where(eq(ruleSettings.ruleId, sourceSilent.id));
  const multiplier = resolveParams(sourceSilent, stored?.params).params.intervalMultiplier;
  const silent = await db
    .select({ name: sources.name, lastSeenAt: sources.lastSeenAt })
    .from(sources)
    .where(
      and(
        isNull(sources.disabledAt),
        ne(sources.name, INTERNAL_SOURCE_NAME),
        isNotNull(sources.lastSeenAt),
        sql`${sources.lastSeenAt} < ${now.toISOString()}::timestamptz - make_interval(secs => ${multiplier} * ${sources.expectedIntervalSeconds})`,
      ),
    )
    .orderBy(desc(sources.lastSeenAt), asc(sources.name));

  const errors = sql<number>`sum(${trafficTopIps.errors4xx})::int`;
  const topIps = await db
    .select({ ip: sql<string>`host(${trafficTopIps.ip})`, errors, requests: sql<number>`sum(${trafficTopIps.requests})::int` })
    .from(trafficTopIps)
    .where(and(gte(trafficTopIps.minute, start), lt(trafficTopIps.minute, end)))
    .groupBy(trafficTopIps.ip)
    .having(sql`sum(${trafficTopIps.errors4xx}) > 0`)
    .orderBy(desc(errors), asc(trafficTopIps.ip))
    .limit(DIGEST_TOP_IPS);

  return { open, openCount, fresh, freshCount, silent, topIps };
}

export function renderDigest(
  data: Awaited<ReturnType<typeof loadDigest>>,
  window: { start: Date; end: Date },
  baseUrl: string,
): { subject: string; text: string; html: string } {
  const d = t.notify.digest;
  const alertLines = (rows: AlertRow[], total: number) => {
    if (rows.length === 0) return [d.none];
    const lines = rows.map((a) =>
      d.alertLine({
        severity: t.notify.severity[a.severity],
        state: t.notify.state[a.state],
        title: a.title.replace(/\s+/g, " ").trim(),
        since: formatLocal(a.firstSeenAt),
        eventCount: a.eventCount,
        url: alertUrl(baseUrl, a.id),
      }),
    );
    if (total > rows.length) lines.push(d.more({ count: total - rows.length }));
    return lines;
  };
  const text = [
    d.intro({ from: formatLocal(window.start), to: formatLocal(window.end) }),
    "",
    d.openHeading({ count: data.openCount }),
    ...alertLines(data.open, data.openCount),
    "",
    d.newHeading({ count: data.freshCount }),
    ...alertLines(data.fresh, data.freshCount),
    "",
    d.silentHeading({ count: data.silent.length }),
    ...(data.silent.length === 0
      ? [d.none]
      : data.silent.map((s) => d.silentLine({ source: s.name, lastSeen: formatLocal(s.lastSeenAt!) }))),
    "",
    d.topIpsHeading,
    ...(data.topIps.length === 0 ? [d.none] : data.topIps.map((r) => d.ipLine(r))),
    "",
    d.panel({ url: baseUrl }),
    "",
    d.footer,
  ].join("\n");
  const subject = d.subject({ date: formatInTimeZone(window.end, BUSINESS_TIME_ZONE, "dd.MM.yyyy") });
  return { subject, text, html: textToHtml(text, baseUrl) };
}

/** Handler of `digest.send`. Throws when a retryable e-mail failure needs pg-boss to run the job again. */
export async function sendDigest(deps: DigestDeps = {}): Promise<DigestResult> {
  const now = deps.now ?? new Date();
  const to = (await db.select().from(recipients).where(eq(recipients.digest, true))).filter((r) => r.email);
  if (to.length === 0) return { status: "no_recipients", emails: 0 };

  const window = digestWindow(now);
  const message = renderDigest(await loadDigest(now, window.start, window.end), window, deps.publicUrl ?? publicUrl());
  const transport = deps.email ?? getEmailTransport();
  let emails = 0;
  let retryable: unknown = null;
  for (const r of to) {
    try {
      await transport.send({
        from: mailFrom(),
        to: { name: r.name, address: r.email! },
        ...message,
        // One digest per (window, recipient): a pg-boss retry of the job does not resend the ones that went out.
        idempotencyKey: `cyberworks:digest:${window.end.toISOString()}:${r.id}`,
      });
      emails += 1;
    } catch (err) {
      const again = !(err instanceof EmailTransportError) || err.retryable;
      console.warn(
        `[digest] e-mail to recipient ${r.id} failed (${again ? "retryable" : "permanent"}): ${err instanceof Error ? err.message : String(err)}`,
      );
      if (again) retryable ??= err;
    }
  }
  if (retryable) throw retryable;
  return { status: emails > 0 ? "sent" : "failed", emails };
}
