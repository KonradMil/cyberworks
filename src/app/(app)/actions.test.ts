/**
 * Panel server actions through the real services and database. `requireOperator` is mocked: with no operator it
 * throws like Next's redirect does, so an action must stop before touching anything.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db/client";
import { alerts, events, mutes, recipients, ruleSettings, settings, sourceKeys, sources } from "@/db/schema";
import { t } from "@/i18n";
import { getSource } from "@/server/queries/sources";
import { hashKey } from "@/server/sources/keys";
import { authenticateKey, ensureInternalSource } from "@/server/sources/service";
import { uniq } from "@/test/db";

const OPERATOR = "op-sub-actions-test";
let signedIn = true;

vi.mock("@/server/auth/session", () => ({
  requireOperator: async () => {
    if (!signedIn) throw new Error("NEXT_REDIRECT");
    return { sessionId: "s", expiresAt: new Date(), sid: "sid", organizationId: "org", operator: { subject: OPERATOR, name: "Test" } };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const actions = await import("./actions");

afterAll(async () => {
  await closeDb();
});

beforeEach(() => {
  signedIn = true;
});

/** `panel.setting.changed` events of this operator recorded after `since`. */
async function changesSince(since: Date) {
  const internal = await ensureInternalSource();
  return db
    .select({ attributes: events.attributes })
    .from(events)
    .where(
      and(
        eq(events.sourceId, internal.id),
        eq(events.kind, "panel.setting.changed"),
        eq(events.actorSub, OPERATOR),
        sql`${events.receivedAt} >= ${since.toISOString()}::timestamptz`,
      ),
    );
}

async function newAlert() {
  const [row] = await db
    .insert(alerts)
    .values({
      ruleId: "trap-paths",
      groupKey: `ip:${uniq("203.0.113")}`,
      severity: "warning",
      title: "Tytuł",
      reason: "Przyczyna.",
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
    })
    .returning();
  return row!;
}

describe("without an operator session", () => {
  it("every action refuses before changing anything", async () => {
    signedIn = false;
    const alert = await newAlert();
    const name = uniq("nosession");
    const calls: Array<() => Promise<unknown>> = [
      () => actions.acknowledgeAlertAction(alert.id),
      () => actions.closeAlertAction({ alertId: alert.id }),
      () => actions.muteAlertAction({ alertId: alert.id, duration: "1h", reason: "x" }),
      () => actions.deleteMuteAction(alert.id),
      () => actions.createSourceAction({ name, kind: "app", environment: "production", expectedIntervalSeconds: 60 }),
      () => actions.rotateKeyAction(alert.id),
      () => actions.revokeKeyAction(alert.id),
      () => actions.updateRuleAction({ ruleId: "trap-paths", enabled: false, params: {} }),
      () => actions.saveIpListAction({ key: "allowedIps", entries: "10.0.0.0/8" }),
      () => actions.createRecipientAction({ name, email: "", phone: "", smsCritical: false, emailAll: false, digest: false }),
      () => actions.updateRecipientAction(alert.id, {}),
      () => actions.deleteRecipientAction(alert.id),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow("NEXT_REDIRECT");
    expect((await db.select().from(alerts).where(eq(alerts.id, alert.id)))[0]!.state).toBe("open");
    expect(await db.select().from(sources).where(eq(sources.name, name))).toEqual([]);
    expect(await db.select().from(recipients).where(eq(recipients.name, name))).toEqual([]);
  });
});

describe("sources", () => {
  it("returns the key once; later reads never expose it or its hash", async () => {
    const since = new Date();
    const name = uniq("src");
    const result = await actions.createSourceAction({ name, kind: "server", environment: "production", expectedIntervalSeconds: "120" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { key, sourceId } = result.data;
    expect(key).toMatch(/^cw_/);
    expect((await authenticateKey(`Bearer ${key}`, new Date()))?.id).toBe(sourceId);

    const detail = await getSource(sourceId);
    expect(detail?.expectedIntervalSeconds).toBe(120);
    expect(detail?.keys).toHaveLength(1);
    const serialised = JSON.stringify(detail);
    expect(serialised).not.toContain(key);
    expect(serialised).not.toContain(hashKey(key));
    expect(detail!.keys[0]!.prefix).toBe(key.slice(0, 8));

    const changes = await changesSince(since);
    expect(changes.map((c) => c.attributes)).toContainEqual({ action: "source.create", sourceId });
    expect(JSON.stringify(changes)).not.toContain(key);
  });

  it("refuses duplicate and reserved names", async () => {
    const name = uniq("dup");
    expect((await actions.createSourceAction({ name, kind: "app", environment: "production", expectedIntervalSeconds: 60 })).ok).toBe(true);
    expect(await actions.createSourceAction({ name, kind: "app", environment: "production", expectedIntervalSeconds: 60 })).toEqual({
      ok: false,
      error: t.panel.errors.sourceNameTaken,
      fields: ["name"],
    });
    expect(await actions.createSourceAction({ name: "CyberWorks", kind: "app", environment: "production", expectedIntervalSeconds: 60 })).toMatchObject({
      ok: false,
      error: t.panel.errors.sourceNameReserved,
    });
    expect(await actions.createSourceAction({ name: "", kind: "x", environment: "production", expectedIntervalSeconds: 1 })).toMatchObject({
      ok: false,
      fields: expect.arrayContaining(["name", "kind", "expectedIntervalSeconds"]),
    });
  });

  it("rotates and revokes keys, but never issues one for the internal source", async () => {
    const created = await actions.createSourceAction({ name: uniq("rot"), kind: "app", environment: "staging", expectedIntervalSeconds: 60 });
    if (!created.ok) throw new Error("create failed");
    const rotated = await actions.rotateKeyAction(created.data.sourceId);
    expect(rotated.ok).toBe(true);
    const keys = await db.select().from(sourceKeys).where(eq(sourceKeys.sourceId, created.data.sourceId));
    expect(keys).toHaveLength(2);
    const old = keys.find((k) => k.keyHash === hashKey(created.data.key))!;
    expect(old.expiresAt).not.toBeNull();
    expect((await actions.revokeKeyAction(old.id)).ok).toBe(true);
    expect(await authenticateKey(`Bearer ${created.data.key}`, new Date())).toBeNull();
    expect((await actions.revokeKeyAction(old.id)).ok).toBe(false);

    const internal = await ensureInternalSource();
    expect(await actions.rotateKeyAction(internal.id)).toMatchObject({ ok: false });
    expect(await db.select().from(sourceKeys).where(eq(sourceKeys.sourceId, internal.id))).toEqual([]);
  });
});

describe("alerts", () => {
  it("acknowledges, mutes with a reason (not recorded) and closes", async () => {
    const since = new Date();
    const alert = await newAlert();
    expect(await actions.acknowledgeAlertAction(alert.id)).toEqual({ ok: true, data: undefined });
    expect(await actions.acknowledgeAlertAction(alert.id)).toMatchObject({ ok: false, error: t.panel.errors.alertNotOpen });

    expect(await actions.muteAlertAction({ alertId: alert.id, duration: "1d", reason: "x" })).toMatchObject({ ok: false });
    expect(await actions.muteAlertAction({ alertId: alert.id, duration: "24h", reason: "  " })).toMatchObject({ ok: false, fields: ["reason"] });
    const before = Date.now();
    expect((await actions.muteAlertAction({ alertId: alert.id, duration: "24h", reason: "Nasz test obciążeniowy" })).ok).toBe(true);
    const [m] = await db.select().from(mutes).where(and(eq(mutes.ruleId, alert.ruleId), eq(mutes.groupKey, alert.groupKey)));
    expect(m!.createdBy).toBe(OPERATOR);
    expect(m!.until!.getTime() - before).toBeGreaterThanOrEqual(24 * 3600_000 - 1000);
    expect(m!.until!.getTime() - before).toBeLessThanOrEqual(24 * 3600_000 + 5000);

    expect((await actions.closeAlertAction({ alertId: alert.id, note: "Sprawdzone, to my." })).ok).toBe(true);
    const [closed] = await db.select().from(alerts).where(eq(alerts.id, alert.id));
    expect(closed).toMatchObject({ state: "closed", closedBy: OPERATOR, note: "Sprawdzone, to my." });

    expect((await actions.deleteMuteAction(m!.id)).ok).toBe(true);
    expect(await db.select().from(mutes).where(eq(mutes.id, m!.id))).toEqual([]);

    const recorded = JSON.stringify(await changesSince(since));
    expect(recorded).toContain("mute.delete");
    expect(recorded).not.toContain("obciążeniowy");
    expect(recorded).not.toContain("Sprawdzone");
  });

  it("mutes permanently", async () => {
    const alert = await newAlert();
    expect((await actions.muteAlertAction({ alertId: alert.id, duration: "forever", reason: "Stały wyjątek" })).ok).toBe(true);
    const [m] = await db.select().from(mutes).where(and(eq(mutes.ruleId, alert.ruleId), eq(mutes.groupKey, alert.groupKey)));
    expect(m!.until).toBeNull();
  });
});

describe("rules", () => {
  it("validates params with the rule's schema and stores them", async () => {
    expect(await actions.updateRuleAction({ ruleId: "trap-paths", enabled: true, params: { windowMinutes: 5000 } })).toMatchObject({
      ok: false,
      fields: ["windowMinutes"],
    });
    expect(await actions.updateRuleAction({ ruleId: "admin-granted", enabled: true, params: { fromHour: 22, toHour: 6 } })).toMatchObject({
      ok: false,
      error: t.panel.errors.ruleParamsCombination,
    });
    expect(await actions.updateRuleAction({ ruleId: "nope", enabled: true, params: {} })).toMatchObject({ ok: false });
    expect((await actions.updateRuleAction({ ruleId: "trap-paths", enabled: false, params: { threshold: 7 } })).ok).toBe(true);
    const [row] = await db.select().from(ruleSettings).where(eq(ruleSettings.ruleId, "trap-paths"));
    expect(row).toEqual({ ruleId: "trap-paths", enabled: false, params: { threshold: 7, windowMinutes: 5 } });
    await db.delete(ruleSettings).where(eq(ruleSettings.ruleId, "trap-paths"));
  });
});

describe("settings", () => {
  it("accepts IPs and CIDRs in normalised form and rejects anything else", async () => {
    expect(await actions.saveIpListAction({ key: "tunnelIps", entries: "10.0.0.1\nnope, 1.2.3.4/40" })).toEqual({
      ok: false,
      error: t.panel.errors.ipInvalid("nope, 1.2.3.4/40"),
      fields: ["entries"],
    });
    const saved = await actions.saveIpListAction({ key: "tunnelIps", entries: "::FFFF:10.0.0.1\n10.0.0.1, 2001:DB8::/32\n\n" });
    expect(saved).toEqual({ ok: true, data: { entries: ["10.0.0.1", "2001:db8::/32"] } });
    const [row] = await db.select().from(settings).where(eq(settings.key, "tunnelIps"));
    expect(row!.value).toEqual(["10.0.0.1", "2001:db8::/32"]);
    expect((await actions.saveIpListAction({ key: "tunnelIps", entries: "" })).ok).toBe(true);
  });

  it("manages recipients with E.164 phones and channel requirements, recording ids only", async () => {
    const since = new Date();
    const name = uniq("Anna");
    const base = { name, email: "", phone: "", smsCritical: false, emailAll: false, digest: false };
    expect(await actions.createRecipientAction({ ...base, phone: "12345" })).toMatchObject({ ok: false, fields: ["phone"] });
    expect(await actions.createRecipientAction({ ...base, smsCritical: true })).toMatchObject({ ok: false, error: t.panel.errors.smsNeedsPhone });
    expect(await actions.createRecipientAction({ ...base, digest: true })).toMatchObject({ ok: false, error: t.panel.errors.emailNeeded });
    expect(await actions.createRecipientAction({ ...base, email: "nie-email" })).toMatchObject({ ok: false, fields: ["email"] });

    const created = await actions.createRecipientAction({ ...base, email: "anna@example.pl", phone: "600 100 200", smsCritical: true, emailAll: true });
    if (!created.ok) throw new Error(created.error);
    const id = created.data.recipientId;
    expect((await db.select().from(recipients).where(eq(recipients.id, id)))[0]).toMatchObject({ phone: "+48600100200", email: "anna@example.pl" });

    expect((await actions.updateRecipientAction(id, { ...base, email: "anna@example.pl", digest: true })).ok).toBe(true);
    expect((await db.select().from(recipients).where(eq(recipients.id, id)))[0]).toMatchObject({ phone: null, digest: true, smsCritical: false });

    expect((await actions.deleteRecipientAction(id)).ok).toBe(true);
    expect((await actions.deleteRecipientAction(id)).ok).toBe(false);

    const recorded = JSON.stringify(await changesSince(since));
    expect(recorded).toContain("recipient.create");
    expect(recorded).not.toContain("anna@example.pl");
    expect(recorded).not.toContain("600100200");
  });
});
