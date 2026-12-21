/**
 * Alert SMS through SmsWorks (`SMS_TRANSPORT=smsworks`) end to end over the kit's fake portal + fake SmsWorks: every
 * outcome (queued / refused / unavailable / retry), the direct SMSAPI fallback, the e-mail fallback of a refused SMS,
 * and the default (`direct`) that never touches the portal.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPortalClient } from "@mikroapps/app-kit/platform/portal";
import { createSmsWorksClient } from "@mikroapps/app-kit/platform/smsworks";
import {
  createFakePortal,
  createFakeSmsWorks,
  FAKE_ISSUER,
  FAKE_SERVICES,
  type FakePortal,
  type FakeSmsWorks,
} from "@mikroapps/app-kit/testing";
import { closeDb, db } from "@/db/client";
import { alertDeliveries, alerts, recipients } from "@/db/schema";
import { uniq } from "@/test/db";
import { APP_KEY, PLATFORM_REQUIRES } from "@/server/platform/manifest";
import { notifyAlert, type NotifyDeps } from "./alerts";
import { createMemoryTransport, EmailTransportError, type EmailTransport } from "./email";
import { createSmsApiClient, type FetchLike } from "./sms";
import { SMSWORKS_ATTEMPTS, smsWorksKey } from "./smsworks";

const NOW = new Date("2027-05-10T09:30:00Z");
const PUBLIC_URL = "https://cyberworks.example.pl";
const ORG = "00000000-0000-4000-8000-00000000a11c";

const mail = createMemoryTransport();
let smsRequests: URLSearchParams[] = [];
const fakeSmsApi: FetchLike = async (_url, init) => {
  smsRequests.push(new URLSearchParams(String(init?.body)));
  return new Response(JSON.stringify({ count: 1, list: [{ id: "1", points: 0.16, status: "QUEUE" }] }), { status: 200 });
};

let portal: FakePortal;
let smsworks: FakeSmsWorks;
let ids: { bartek: string; ewa: string; duty: string };

function deps(over: Partial<NotifyDeps> = {}): NotifyDeps {
  return {
    now: NOW,
    email: mail,
    sms: createSmsApiClient({ token: "smsapi-token", fetch: fakeSmsApi }),
    publicUrl: PUBLIC_URL,
    smsTransport: "smsworks",
    smsOrganizationId: ORG,
    smsWorks: createSmsWorksClient({
      portal: createPortalClient(
        { issuer: FAKE_ISSUER, servicesUrl: FAKE_SERVICES, clientId: APP_KEY, clientSecret: "s", ownApp: APP_KEY, requires: PLATFORM_REQUIRES },
        { fetch: portal.fetch },
      ),
    }),
    ...over,
  };
}

async function criticalAlert() {
  const [row] = await db
    .insert(alerts)
    .values({
      ruleId: uniq("smsworks-rule"),
      groupKey: "ip:203.0.113.9",
      severity: "critical",
      state: "open",
      title: "Przejęcie konta administratora",
      reason: "Nowy administrator spoza listy.",
      firstSeenAt: new Date(NOW.getTime() - 60_000),
      lastSeenAt: NOW,
      eventCount: 1,
    })
    .returning();
  return row!;
}

async function smsRows(alertId: string) {
  return db
    .select()
    .from(alertDeliveries)
    .where(and(eq(alertDeliveries.alertId, alertId), eq(alertDeliveries.channel, "sms")));
}

async function row(alertId: string, recipientId: string, channel: "sms" | "email") {
  const [r] = await db
    .select()
    .from(alertDeliveries)
    .where(
      and(eq(alertDeliveries.alertId, alertId), eq(alertDeliveries.recipientId, recipientId), eq(alertDeliveries.channel, channel)),
    );
  return r;
}

const notified = async (id: string) => (await db.select().from(alerts).where(eq(alerts.id, id)))[0]!.notifiedSeverity;
const mailTo = () => mail.sent.map((m) => (m.to as { address: string }).address).sort();

beforeAll(async () => {
  await db.delete(recipients);
  const rows = await db
    .insert(recipients)
    .values([
      { name: "Bartek", email: "bartek@example.pl", emailAll: true },
      // SMS for critical alerts, an address, but no e-mail for every alert: the e-mail fallback of a refused SMS.
      { name: "Ewa", email: "ewa@example.pl", phone: "+48600100200", smsCritical: true },
      { name: "Dyżur", phone: "+48600100300", smsCritical: true },
    ])
    .returning();
  ids = { bartek: rows[0]!.id, ewa: rows[1]!.id, duty: rows[2]!.id };
});

beforeEach(() => {
  mail.clear();
  smsRequests = [];
  smsworks = createFakeSmsWorks();
  portal = createFakePortal({ apps: [smsworks], ownApp: APP_KEY });
});

afterAll(async () => {
  await db.delete(recipients);
  await closeDb();
});

describe("notifyAlert with SMS_TRANSPORT=smsworks", () => {
  it("default transport (direct): SMSAPI as before, the portal is never asked", async () => {
    const alert = await criticalAlert();
    const { smsTransport: _ignored, ...rest } = deps();
    const saved = process.env.SMS_TRANSPORT;
    delete process.env.SMS_TRANSPORT;
    try {
      expect(await notifyAlert(alert.id, rest)).toMatchObject({ status: "sent", emails: 1, sms: 2 });
    } finally {
      if (saved !== undefined) process.env.SMS_TRANSPORT = saved;
    }
    expect(smsRequests.map((p) => p.get("to")).sort()).toEqual(["48600100200", "48600100300"]);
    expect(portal.requests).toHaveLength(0);
    expect(smsworks.messages).toHaveLength(0);
    for (const r of await smsRows(alert.id)) expect(r).toMatchObject({ status: "sent", reason: null, providerMessageId: null });
  });

  it("queued → sent through SmsWorks with a stable key per (alert, severity, recipient); no direct SMS", async () => {
    const alert = await criticalAlert();
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", emails: 1, sms: 2 });
    expect(smsRequests).toHaveLength(0);
    expect(smsworks.messages.map((m) => m.to).sort()).toEqual(["+48600100200", "+48600100300"]);
    const ewa = smsworks.messages.find((m) => m.to === "+48600100200")!;
    expect(ewa).toMatchObject({
      organizationId: ORG,
      idempotencyKey: smsWorksKey(alert.id, "critical", ids.ewa),
      text: `CyberWorks: Przejecie konta administratora. ${PUBLIC_URL}/alarmy/${alert.id}`,
      confidential: false,
    });
    expect(portal.tokens.every((t) => t.scope === "smsworks:messages:write" && t.organizationId === ORG)).toBe(true);
    expect(await row(alert.id, ids.ewa, "sms")).toMatchObject({ status: "sent", reason: null, providerMessageId: ewa.id });
    expect(mailTo()).toEqual(["bartek@example.pl"]);
    expect(await notified(alert.id)).toBe("critical");
  });

  it("refused (budget) → SMS failed with the reason, never sent directly; Ewa gets the alert by e-mail instead", async () => {
    smsworks.outcome = "budget_exceeded";
    const alert = await criticalAlert();
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", emails: 2, sms: 0 });
    expect(smsRequests).toHaveLength(0);
    for (const r of await smsRows(alert.id)) {
      expect(r).toMatchObject({ status: "failed_permanent", reason: "smsworks_refused:budget_exceeded" });
    }
    // Dyżur has no address: no fallback. Bartek gets the e-mail anyway (emailAll), only once.
    expect(mailTo()).toEqual(["bartek@example.pl", "ewa@example.pl"]);
    expect(await row(alert.id, ids.ewa, "email")).toMatchObject({ status: "sent" });
    expect(await row(alert.id, ids.duty, "email")).toBeUndefined();
    expect(await notified(alert.id)).toBe("critical");

    // A later run sends nothing again.
    mail.clear();
    await db.update(alerts).set({ notifiedSeverity: null }).where(eq(alerts.id, alert.id));
    await notifyAlert(alert.id, deps());
    expect(mail.sent).toHaveLength(0);
    expect(smsRequests).toHaveLength(0);
  });

  it("refused (invalid recipient / limit) → final for that SMS too", async () => {
    smsworks.next.push("invalid_recipient", "limit_exceeded");
    const alert = await criticalAlert();
    await notifyAlert(alert.id, deps());
    expect(smsRequests).toHaveLength(0);
    expect((await smsRows(alert.id)).map((r) => r.reason).sort()).toEqual([
      "smsworks_refused:invalid_recipient",
      "smsworks_refused:limit_exceeded",
    ]);
  });

  it("refused while a retry of another delivery is pending: the e-mail fallback is still planned on the next run", async () => {
    smsworks.next.push("budget_exceeded");
    const alert = await criticalAlert();
    let failMail = true;
    const flaky: EmailTransport = {
      send: async (m) => {
        if (failMail && (m.to as { address: string }).address === "ewa@example.pl") {
          failMail = false;
          throw new EmailTransportError("421 try later", { retryable: true, responseCode: 421 });
        }
        return mail.send(m);
      },
    };
    await expect(notifyAlert(alert.id, deps({ email: flaky }))).rejects.toThrow(/421/);
    expect(await row(alert.id, ids.ewa, "email")).toMatchObject({ status: "failed_retryable", reason: "email:421" });
    // The SMS refusal is final; the retried job re-plans Ewa's e-mail from the ledger and sends it.
    expect(await notifyAlert(alert.id, deps({ email: flaky }))).toMatchObject({ status: "sent" });
    expect(await row(alert.id, ids.ewa, "email")).toMatchObject({ status: "sent", reason: null });
    expect(smsRequests).toHaveLength(0);
  });

  it("every SMS refused and nobody to e-mail → the alert stays unnotified (status failed)", async () => {
    await db.update(recipients).set({ email: null }).where(eq(recipients.id, ids.ewa));
    await db.update(recipients).set({ emailAll: false }).where(eq(recipients.id, ids.bartek));
    try {
      smsworks.outcome = "budget_exceeded";
      const alert = await criticalAlert();
      expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "failed" });
      expect(await notified(alert.id)).toBeNull();
      expect(smsRequests).toHaveLength(0);
    } finally {
      await db.update(recipients).set({ email: "ewa@example.pl" }).where(eq(recipients.id, ids.ewa));
      await db.update(recipients).set({ emailAll: true }).where(eq(recipients.id, ids.bartek));
    }
  });

  it("unavailable (SmsWorks not enabled for the company) → sent directly at once, with the reason", async () => {
    smsworks.outcome = "not_enabled";
    const alert = await criticalAlert();
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
    expect(smsworks.messages).toHaveLength(0);
    for (const r of await smsRows(alert.id)) {
      expect(r).toMatchObject({ status: "sent", reason: "direct_after_smsworks_unavailable:not_enabled" });
    }
  });

  it("SmsWorks not configured (no portal client / company) → direct", async () => {
    const alert = await criticalAlert();
    expect(await notifyAlert(alert.id, deps({ smsWorks: null }))).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
    expect((await smsRows(alert.id))[0]!.reason).toBe("direct_after_smsworks_unavailable:not_configured");

    const other = await criticalAlert();
    smsRequests = [];
    expect(await notifyAlert(other.id, deps({ smsOrganizationId: null }))).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
  });

  it("retry (5xx) → job retry with the SAME key; SmsWorks accepting on the 2nd attempt sends no direct SMS", async () => {
    smsworks.next.push("server_error", "server_error");
    const alert = await criticalAlert();
    await expect(notifyAlert(alert.id, deps())).rejects.toThrow(/retry: server_error/);
    for (const r of await smsRows(alert.id)) {
      expect(r).toMatchObject({ status: "failed_retryable", reason: "smsworks_retry:server_error", attempts: 1 });
    }
    expect(smsRequests).toHaveLength(0);

    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(0);
    expect(smsworks.messages).toHaveLength(2);
    const keys = portal.requests.filter((r) => r.url.includes("/actions/")).map((r) => r.headers["idempotency-key"]);
    expect(new Set(keys)).toEqual(
      new Set([smsWorksKey(alert.id, "critical", ids.ewa), smsWorksKey(alert.id, "critical", ids.duty)]),
    );
    expect(keys).toHaveLength(4);
  });

  it(`retry on every attempt → direct SMSAPI on attempt ${SMSWORKS_ATTEMPTS} (an alert does not wait for SmsWorks)`, async () => {
    smsworks.outcome = "rate_limited";
    const alert = await criticalAlert();
    for (let attempt = 1; attempt < SMSWORKS_ATTEMPTS; attempt += 1) {
      await expect(notifyAlert(alert.id, deps())).rejects.toThrow(/rate_limited/);
      expect(smsRequests).toHaveLength(0);
    }
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
    for (const r of await smsRows(alert.id)) {
      expect(r).toMatchObject({
        status: "sent",
        attempts: SMSWORKS_ATTEMPTS,
        reason: "direct_after_smsworks_retry:rate_limited",
      });
    }
    // SMSAPI's idx still guards the direct path.
    expect(smsRequests[0]!.get("check_idx")).toBe("1");
  });

  it("portal token endpoint down (SmsWorks never called) → direct at once", async () => {
    portal.failTokenNext(503, 10);
    const alert = await criticalAlert();
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
    expect(smsworks.messages).toHaveLength(0);
    expect((await smsRows(alert.id))[0]!.reason).toBe("direct_after_smsworks_retry:token_unavailable");
  });

  it("portal unreachable (catalogue fails) → retried, then direct: the alert still goes out", async () => {
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const unreachable = () =>
      deps({
        smsWorks: createSmsWorksClient({
          portal: createPortalClient(
            { issuer: FAKE_ISSUER, servicesUrl: FAKE_SERVICES, clientId: APP_KEY, clientSecret: "s", ownApp: APP_KEY, requires: PLATFORM_REQUIRES },
            { fetch: down },
          ),
        }),
      });
    const alert = await criticalAlert();
    for (let attempt = 1; attempt < SMSWORKS_ATTEMPTS; attempt += 1) {
      await expect(notifyAlert(alert.id, unreachable())).rejects.toThrow(/retry/);
    }
    expect(await notifyAlert(alert.id, unreachable())).toMatchObject({ status: "sent", sms: 2 });
    expect(smsRequests).toHaveLength(2);
  });
});
