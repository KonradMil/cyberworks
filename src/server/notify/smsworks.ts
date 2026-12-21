/**
 * Alert SMS through SmsWorks (app-kit `platform/smsworks`), billed in the portal to the operator's company – behind
 * `SMS_TRANSPORT=smsworks`. The default (`direct`, also any other value) keeps the direct SMSAPI path of ./sms.ts and
 * changes nothing.
 *
 * Environment (only read with `SMS_TRANSPORT=smsworks`):
 * - `CYBERWORKS_SMS_ORGANIZATION_ID` – the mikroapps company the SMS are sent (and billed) for; default
 *   `CYBERWORKS_ORGANIZATION_ID` (the operators' company). It must have CyberWorks AND SmsWorks enabled.
 * - `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` – the app's portal client (app → app tokens); optional
 *   `MIKROAPPS_URL` / `PLATFORM_SERVICES_URL` / `PLATFORM_APP_API_BASES` as in the kit.
 * - `SMSAPI_TOKEN` stays required: it is the fallback that keeps alerts going out when SmsWorks or the portal is down.
 *
 * How the four outcomes are handled (src/server/notify/alerts.ts):
 * - `queued` → delivered (SmsWorks sends and bills it; its message id is kept on the delivery row);
 * - `refused` → final: the SMS delivery fails with the reason and is NOT sent another way (a budget or limit the
 *   owner set, a number SmsWorks rejects); the recipient gets the alert by e-mail instead when they have an address
 *   and would not get the e-mail anyway;
 * - `unavailable` → SmsWorks certainly did not take it (not enabled, no token or scope): sent directly at once;
 * - `retry` → retried by the job with the SAME idempotency key, at most {@link SMSWORKS_ATTEMPTS} attempts, then
 *   sent directly. See {@link fallsBackToDirect} for why an alert, unlike an ordinary notification, does not wait
 *   for SmsWorks indefinitely.
 */
import { createPortalClient } from "@mikroapps/app-kit/platform/portal";
import { portalClientConfigFromEnv } from "@mikroapps/app-kit/platform/config";
import { createSmsWorksClient, smsTransport, type SmsTransport, type SmsWorksClient } from "@mikroapps/app-kit/platform/smsworks";
import { APP_KEY, PLATFORM_REQUIRES } from "@/server/platform/manifest";

export { smsTransport, type SmsTransport };

type Env = Record<string, string | undefined>;

/**
 * Attempts of one SMS delivery through SmsWorks before it goes directly through SMSAPI. With the job's retry policy
 * (NOTIFY_RETRY: 30 s, then 1 min) the third attempt runs ≈ 1.5 min after the first.
 */
export const SMSWORKS_ATTEMPTS = 3;

/**
 * `retry` reasons for which SmsWorks certainly never saw the request: the portal refused or failed to issue the
 * app → app token (`token_unavailable`), so the call to SmsWorks was not made – sending directly at once cannot
 * send the alert twice.
 */
const NOT_SENT_RETRY_REASONS: ReadonlySet<string> = new Set(["token_unavailable"]);

/**
 * Whether a `retry` answer on this attempt (1-based) is to be sent directly now instead of retried.
 *
 * The kit's rule for `retry` is "never switch to direct sending": SmsWorks may already have queued the message, so a
 * direct send could deliver it twice and bill it twice. For an ordinary notification that rule is right. A critical
 * security alert is different: the cost of an operator not learning about it for as long as SmsWorks or the portal
 * is down (pg-boss would give up after ~15 min) is far higher than the cost of a duplicate SMS on our own SMSAPI
 * account. So CyberWorks keeps to the rule for a short, bounded time – {@link SMSWORKS_ATTEMPTS} attempts with the
 * same key, which absorb a 429 or a brief 5xx – and then sends directly, accepting that SmsWorks may deliver its copy
 * too. Answers that prove SmsWorks never got the request ({@link NOT_SENT_RETRY_REASONS}) go direct at once.
 * SMSAPI's own `idx` + `check_idx` still keep the direct path itself from sending twice.
 */
export function fallsBackToDirect(reason: string, attempt: number): boolean {
  return NOT_SENT_RETRY_REASONS.has(reason) || attempt >= SMSWORKS_ATTEMPTS;
}

/** `CYBERWORKS_SMS_ORGANIZATION_ID`, else `CYBERWORKS_ORGANIZATION_ID`; null when neither is set. */
export function smsOrganizationId(env: Env = process.env): string | null {
  return env.CYBERWORKS_SMS_ORGANIZATION_ID?.trim() || env.CYBERWORKS_ORGANIZATION_ID?.trim() || null;
}

/** Names of variables SmsWorks sending needs that are missing (empty = complete). Names only, never values. */
export function missingSmsWorksEnv(env: Env = process.env): string[] {
  const missing: string[] = [];
  for (const name of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"]) if (!env[name]?.trim()) missing.push(name);
  if (!smsOrganizationId(env)) missing.push("CYBERWORKS_SMS_ORGANIZATION_ID");
  return missing;
}

/** Idempotency key of one alert SMS through SmsWorks: one per (alert, severity, recipient), like its ledger row. */
export function smsWorksKey(alertId: string, severity: string, recipientId: string): string {
  return `cyberworks-alert-${alertId}-${severity}-${recipientId}`;
}

const g = globalThis as unknown as { __cyberworksSmsWorks?: SmsWorksClient | null };

export function setSmsWorksClient(client: SmsWorksClient | null | undefined): void {
  g.__cyberworksSmsWorks = client;
}

/** The process-wide SmsWorks client; null when the portal client is not configured (then SMS go directly). */
export function getSmsWorksClient(env: Env = process.env): SmsWorksClient | null {
  if (g.__cyberworksSmsWorks === undefined) {
    const config = portalClientConfigFromEnv(env, { ownApp: APP_KEY, requires: PLATFORM_REQUIRES });
    g.__cyberworksSmsWorks = config ? createSmsWorksClient({ portal: createPortalClient(config) }) : null;
  }
  return g.__cyberworksSmsWorks;
}
