/**
 * Notification settings the worker needs before it starts (src/jobs/worker.ts): without them alerts would silently
 * never reach anyone. Only variable *names* are reported – never values.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { recipients } from "@/db/schema";
import { selectMailTransport } from "./email";
import { missingSmsWorksEnv, smsTransport } from "./smsworks";

export interface NotifyEnvOptions {
  /** Some recipient gets SMS for critical alerts (`smsCritical`): `SMSAPI_TOKEN` is required too. */
  sms: boolean;
}

const set = (v: string | undefined) => v !== undefined && v.trim() !== "";

/**
 * Names of missing notification variables (empty = complete). The public URL may come from `APP_URL`. The e-mail
 * transport's variables come from {@link selectMailTransport}: `APPMAILER_API_URL` + `APPMAILER_API_KEY` (no
 * `SMTP_*` needed) or, when neither is set, `SMTP_HOST` + `SMTP_PORT` (+ `SMTP_PASS` with `SMTP_USER`).
 */
export function missingNotifyEnv(env: Record<string, string | undefined>, options: NotifyEnvOptions): string[] {
  const missing: string[] = [];
  if (!set(env.CYBERWORKS_PUBLIC_URL) && !set(env.APP_URL)) missing.push("CYBERWORKS_PUBLIC_URL");
  missing.push(...selectMailTransport(env).problems);
  if (!set(env.MAIL_FROM)) missing.push("MAIL_FROM");
  if (options.sms && !set(env.SMSAPI_TOKEN)) missing.push("SMSAPI_TOKEN");
  return missing;
}

/** Whether any recipient gets SMS for critical alerts. */
export async function smsRecipientsExist(): Promise<boolean> {
  return (await db.$count(recipients, eq(recipients.smsCritical, true))) > 0;
}

/** The worker's start-up message for {@link missingNotifyEnv}, or null when nothing is missing. */
export function notifyEnvError(missing: readonly string[]): string | null {
  if (missing.length === 0) return null;
  const smtpHint = missing.some((name) => name.startsWith("SMTP_"))
    ? " (or APPMAILER_API_URL and APPMAILER_API_KEY instead of SMTP_*)"
    : "";
  return `[worker] notification settings missing: ${missing.join(", ")}${smtpHint} – set them (see .env.example) and start the worker again`;
}

/**
 * The worker's start-up warning for `SMS_TRANSPORT=smsworks` with an incomplete SmsWorks setup, or null. Only a
 * warning: SMS then go directly through SMSAPI (still required), so no alert is lost – refusing to start would stop
 * the e-mails too.
 */
export function smsWorksEnvWarning(env: Record<string, string | undefined>, options: NotifyEnvOptions): string | null {
  if (!options.sms || smsTransport(env) !== "smsworks") return null;
  const missing = missingSmsWorksEnv(env);
  if (missing.length === 0) return null;
  return `[worker] SMS_TRANSPORT=smsworks but ${missing.join(", ")} missing – alert SMS go directly through SMSAPI`;
}
