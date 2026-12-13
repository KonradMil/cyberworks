"use server";

/**
 * Server actions of the panel. Every action: `requireOperator()` first (the layout's guard is not enough), a zod
 * check of its input, the change, a `panel.setting.changed` event (attributes = action name + ids only; the alerts
 * service records its own), and a revalidation of the panel. Failures come back as `{ ok: false, error }` with a
 * Polish message; an unauthenticated call never gets that far (`requireOperator` redirects).
 */
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db/client";
import { alerts, mutes, recipients, ruleSettings, settings, sourceKeys, sources } from "@/db/schema";
import { t } from "@/i18n";
import { acknowledge, close, mute } from "@/server/alerts/service";
import { requireOperator } from "@/server/auth/session";
import { normalizePhone } from "@/server/notify/sms";
import { recordPanelChange } from "@/server/panel/audit";
import { MUTE_DURATIONS, muteUntil } from "@/server/panel/mute-durations";
import { isUuid } from "@/server/queries/util";
import { normaliseIpEntry } from "@/server/rules/ip-list";
import { getRule } from "@/server/rules/registry";
import { createSource, INTERNAL_SOURCE_NAME, revokeKey, rotateKey } from "@/server/sources/service";

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string; fields?: string[] };

const errors = t.panel.errors;

function ok(): ActionResult;
function ok<T>(data: T): ActionResult<T>;
function ok<T>(data?: T): ActionResult<T | undefined> {
  return { ok: true, data };
}

function fail(error: string, fields?: string[]): { ok: false; error: string; fields?: string[] } {
  return fields && fields.length > 0 ? { ok: false, error, fields } : { ok: false, error };
}

/** Field names (first path segment) of a zod error, for marking inputs invalid. */
function issueFields(error: z.ZodError): string[] {
  return [...new Set(error.issues.map((i) => String(i.path[0] ?? "")).filter((f) => f !== ""))];
}

function refresh(): void {
  revalidatePath("/", "layout");
}

async function operatorSub(): Promise<string> {
  return (await requireOperator()).operator.subject;
}

const uuidLike = z.string().refine(isUuid);

// ---------------------------------------------------------------------------------------------------------------
// Alerts

export async function acknowledgeAlertAction(alertId: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = uuidLike.safeParse(alertId);
  if (!parsed.success) return fail(errors.notFound);
  if (!(await acknowledge(parsed.data, by))) return fail(errors.alertNotOpen);
  refresh();
  return ok();
}

const closeInput = z.object({ alertId: uuidLike, note: z.string().trim().max(2000).optional() });

export async function closeAlertAction(input: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = closeInput.safeParse(input);
  if (!parsed.success) return fail(errors.invalid, issueFields(parsed.error));
  const note = parsed.data.note ? parsed.data.note : undefined;
  if (!(await close(parsed.data.alertId, by, note))) return fail(errors.alertClosed);
  refresh();
  return ok();
}

const muteInput = z.object({
  alertId: uuidLike,
  duration: z.enum(MUTE_DURATIONS),
  reason: z.string().trim().min(1).max(500),
});

export async function muteAlertAction(input: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = muteInput.safeParse(input);
  if (!parsed.success) return fail(errors.invalid, issueFields(parsed.error));
  const [alert] = await db
    .select({ ruleId: alerts.ruleId, groupKey: alerts.groupKey })
    .from(alerts)
    .where(eq(alerts.id, parsed.data.alertId));
  if (!alert) return fail(errors.notFound);
  const now = new Date();
  await mute({ ...alert, until: muteUntil(parsed.data.duration, now), reason: parsed.data.reason, by }, now);
  refresh();
  return ok();
}

export async function deleteMuteAction(muteId: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = uuidLike.safeParse(muteId);
  if (!parsed.success) return fail(errors.notFound);
  const [deleted] = await db.delete(mutes).where(eq(mutes.id, parsed.data)).returning({ id: mutes.id, ruleId: mutes.ruleId });
  if (!deleted) return fail(errors.notFound);
  await recordPanelChange(by, { action: "mute.delete", muteId: deleted.id, ruleId: deleted.ruleId });
  refresh();
  return ok();
}

// ---------------------------------------------------------------------------------------------------------------
// Sources

const createSourceInput = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["app", "server"]),
  environment: z.string().trim().min(1).max(40),
  expectedIntervalSeconds: z.coerce.number().int().min(10).max(86_400),
});

/** Postgres unique violation (SQLSTATE 23505), also when wrapped by drizzle. */
function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

/** Creates a source and its first key. The key is in this response only – it is never readable again. */
export async function createSourceAction(input: unknown): Promise<ActionResult<{ sourceId: string; name: string; key: string }>> {
  const by = await operatorSub();
  const parsed = createSourceInput.safeParse(input);
  if (!parsed.success) return fail(errors.invalid, issueFields(parsed.error));
  if (parsed.data.name.toLowerCase() === INTERNAL_SOURCE_NAME) return fail(errors.sourceNameReserved, ["name"]);
  let created: Awaited<ReturnType<typeof createSource>>;
  try {
    created = await createSource(parsed.data);
  } catch (err) {
    if (isUniqueViolation(err)) return fail(errors.sourceNameTaken, ["name"]);
    throw err;
  }
  await recordPanelChange(by, { action: "source.create", sourceId: created.source.id });
  refresh();
  return ok({ sourceId: created.source.id, name: created.source.name, key: created.key });
}

/** An external source by id; CyberWorks' own source never gets keys (nothing outside may send as it). */
async function externalSource(sourceId: string) {
  const [row] = await db.select({ id: sources.id, name: sources.name }).from(sources).where(eq(sources.id, sourceId));
  return row && row.name !== INTERNAL_SOURCE_NAME ? row : null;
}

export async function rotateKeyAction(sourceId: unknown): Promise<ActionResult<{ key: string }>> {
  const by = await operatorSub();
  const parsed = uuidLike.safeParse(sourceId);
  if (!parsed.success) return fail(errors.notFound);
  const source = await externalSource(parsed.data);
  if (!source) return fail(errors.notFound);
  const { key } = await rotateKey(source.id);
  await recordPanelChange(by, { action: "source.key.rotate", sourceId: source.id });
  refresh();
  return ok({ key });
}

export async function revokeKeyAction(keyId: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = uuidLike.safeParse(keyId);
  if (!parsed.success) return fail(errors.notFound);
  const [key] = await db
    .select({ id: sourceKeys.id, sourceId: sourceKeys.sourceId })
    .from(sourceKeys)
    .where(and(eq(sourceKeys.id, parsed.data), isNull(sourceKeys.revokedAt)));
  if (!key) return fail(errors.notFound);
  await revokeKey(key.id);
  await recordPanelChange(by, { action: "source.key.revoke", sourceId: key.sourceId, keyId: key.id });
  refresh();
  return ok();
}

// ---------------------------------------------------------------------------------------------------------------
// Rules

const ruleInput = z.object({
  ruleId: z.string().min(1).max(100),
  enabled: z.boolean(),
  params: z.record(z.string(), z.unknown()),
});

/** Saves a rule's enabled flag and params (validated by the rule's own schema over its defaults). */
export async function updateRuleAction(input: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = ruleInput.safeParse(input);
  if (!parsed.success) return fail(errors.invalid, issueFields(parsed.error));
  const def = getRule(parsed.data.ruleId);
  if (!def) return fail(errors.notFound);
  const params = def.paramsSchema.safeParse({ ...(def.defaults as Record<string, unknown>), ...parsed.data.params });
  if (!params.success) {
    const fields = issueFields(params.error);
    return fail(fields.length > 0 ? errors.ruleParams : errors.ruleParamsCombination, fields);
  }
  const values = { ruleId: def.id, enabled: parsed.data.enabled, params: params.data as Record<string, unknown> };
  await db
    .insert(ruleSettings)
    .values(values)
    .onConflictDoUpdate({ target: ruleSettings.ruleId, set: { enabled: values.enabled, params: values.params } });
  await recordPanelChange(by, { action: "rule.update", ruleId: def.id });
  refresh();
  return ok();
}

// ---------------------------------------------------------------------------------------------------------------
// Settings

const MAX_IP_ENTRIES = 200;

const ipListInput = z.object({
  key: z.enum(["tunnelIps", "allowedIps"]),
  /** One address or CIDR per line (commas and spaces also separate). */
  entries: z.string().max(20_000),
});

/** Saves `tunnelIps` / `allowedIps`; every entry must be an IP address or a CIDR range. */
export async function saveIpListAction(input: unknown): Promise<ActionResult<{ entries: string[] }>> {
  const by = await operatorSub();
  const parsed = ipListInput.safeParse(input);
  if (!parsed.success) return fail(errors.invalid, issueFields(parsed.error));
  const raw = parsed.data.entries.split(/[\s,;]+/).filter((e) => e !== "");
  const invalid = raw.filter((e) => normaliseIpEntry(e) === null);
  if (invalid.length > 0) return fail(errors.ipInvalid(invalid.slice(0, 5).join(", ")), ["entries"]);
  const entries = [...new Set(raw.map((e) => normaliseIpEntry(e)!))];
  if (entries.length > MAX_IP_ENTRIES) return fail(errors.ipTooMany(MAX_IP_ENTRIES), ["entries"]);
  await db
    .insert(settings)
    .values({ key: parsed.data.key, value: entries })
    .onConflictDoUpdate({ target: settings.key, set: { value: entries } });
  await recordPanelChange(by, { action: "settings.update", setting: parsed.data.key });
  refresh();
  return ok({ entries });
}

const recipientInput = z.object({
  name: z.string().trim().min(1).max(100),
  email: z
    .string()
    .trim()
    .max(254)
    .transform((v) => (v === "" ? null : v))
    .pipe(z.email().nullable()),
  phone: z
    .string()
    .trim()
    .max(32)
    .transform((v) => (v === "" ? null : v)),
  smsCritical: z.boolean(),
  emailAll: z.boolean(),
  digest: z.boolean(),
});

type RecipientValues = Omit<typeof recipients.$inferInsert, "id">;

/** Validated recipient values (phone stored in E.164), or the failure to return. */
function recipientValues(input: unknown): { values: RecipientValues } | { failure: ReturnType<typeof fail> } {
  const parsed = recipientInput.safeParse(input);
  if (!parsed.success) return { failure: fail(errors.invalid, issueFields(parsed.error)) };
  const { phone: rawPhone, ...rest } = parsed.data;
  let phone: string | null = null;
  if (rawPhone !== null) {
    const normalised = normalizePhone(rawPhone);
    if (!normalised.ok) return { failure: fail(errors.phoneInvalid, ["phone"]) };
    phone = `+${normalised.msisdn}`;
  }
  if (rest.smsCritical && !phone) return { failure: fail(errors.smsNeedsPhone, ["phone"]) };
  if ((rest.emailAll || rest.digest) && !rest.email) return { failure: fail(errors.emailNeeded, ["email"]) };
  return { values: { ...rest, phone } };
}

export async function createRecipientAction(input: unknown): Promise<ActionResult<{ recipientId: string }>> {
  const by = await operatorSub();
  const result = recipientValues(input);
  if ("failure" in result) return result.failure;
  const [row] = await db.insert(recipients).values(result.values).returning({ id: recipients.id });
  await recordPanelChange(by, { action: "recipient.create", recipientId: row!.id });
  refresh();
  return ok({ recipientId: row!.id });
}

export async function updateRecipientAction(recipientId: unknown, input: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsedId = uuidLike.safeParse(recipientId);
  if (!parsedId.success) return fail(errors.notFound);
  const result = recipientValues(input);
  if ("failure" in result) return result.failure;
  const updated = await db.update(recipients).set(result.values).where(eq(recipients.id, parsedId.data)).returning({ id: recipients.id });
  if (updated.length === 0) return fail(errors.notFound);
  await recordPanelChange(by, { action: "recipient.update", recipientId: parsedId.data });
  refresh();
  return ok();
}

export async function deleteRecipientAction(recipientId: unknown): Promise<ActionResult> {
  const by = await operatorSub();
  const parsed = uuidLike.safeParse(recipientId);
  if (!parsed.success) return fail(errors.notFound);
  const deleted = await db.delete(recipients).where(eq(recipients.id, parsed.data)).returning({ id: recipients.id });
  if (deleted.length === 0) return fail(errors.notFound);
  await recordPanelChange(by, { action: "recipient.delete", recipientId: parsed.data });
  refresh();
  return ok();
}
