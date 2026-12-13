/**
 * Notification settings the worker needs before it starts (src/jobs/worker.ts): without them alerts would silently
 * never reach anyone. Only variable *names* are reported – never values.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { recipients } from "@/db/schema";

export interface NotifyEnvOptions {
  /** Some recipient gets SMS for critical alerts (`smsCritical`): `SMSAPI_TOKEN` is required too. */
  sms: boolean;
}

const set = (v: string | undefined) => v !== undefined && v.trim() !== "";

/** Names of missing notification variables (empty = complete). The public URL may come from `APP_URL`. */
export function missingNotifyEnv(env: Record<string, string | undefined>, options: NotifyEnvOptions): string[] {
  const missing: string[] = [];
  if (!set(env.CYBERWORKS_PUBLIC_URL) && !set(env.APP_URL)) missing.push("CYBERWORKS_PUBLIC_URL");
  if (!set(env.SMTP_HOST)) missing.push("SMTP_HOST");
  if (!set(env.SMTP_PORT)) missing.push("SMTP_PORT");
  if (set(env.SMTP_USER) && !set(env.SMTP_PASS)) missing.push("SMTP_PASS");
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
  return `[worker] notification settings missing: ${missing.join(", ")} – set them (see .env.example) and start the worker again`;
}
