import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db/client";
import { alerts, mutes, recipients } from "@/db/schema";
import { uniq } from "@/test/db";
import { buildSmsText, notifyAlert, sweepUnnotified, type NotifyDeps } from "./alerts";
import { createMemoryTransport } from "./email";
import { createSmsApiClient, gsm7Length, isGsm7Char, type FetchLike } from "./sms";

const NOW = new Date("2027-05-10T09:30:00Z");
const PUBLIC_URL = "https://watchworks.example.pl";
const TOKEN = "smsapi-secret-token-123";

const mail = createMemoryTransport();
let smsRequests: URLSearchParams[] = [];
let smsReply: () => Response = okSms;

function okSms(): Response {
  return new Response(JSON.stringify({ count: 1, list: [{ id: "1", points: 0.16, number: "48600100200", status: "QUEUE" }] }), {
    status: 200,
  });
}

const fakeFetch: FetchLike = async (_url, init) => {
  smsRequests.push(new URLSearchParams(String(init?.body)));
  return smsReply();
};

function deps(): NotifyDeps {
  return {
    now: NOW,
    email: mail,
    sms: createSmsApiClient({ token: TOKEN, fetch: fakeFetch }),
    publicUrl: PUBLIC_URL,
  };
}

async function createAlert(over: Partial<typeof alerts.$inferInsert> = {}) {
  const [row] = await db
    .insert(alerts)
    .values({
      ruleId: uniq("notify-rule"),
      groupKey: "ip:203.0.113.9",
      severity: "warning",
      state: "open",
      title: "Wiele nieudanych logowań z 203.0.113.9",
      reason: "Nieudane logowania: 40 w 10 min.",
      firstSeenAt: new Date(NOW.getTime() - 60_000),
      lastSeenAt: NOW,
      eventCount: 40,
      ...over,
    })
    .returning();
  return row!;
}

async function reload(id: string) {
  const [row] = await db.select().from(alerts).where(eq(alerts.id, id));
  return row!;
}

const smsPhones = () => smsRequests.map((p) => p.get("to")).sort();
const mailTo = () => mail.sent.map((m) => (typeof m.to === "string" ? m.to : (m.to as { address: string }).address)).sort();

beforeAll(async () => {
  // Test database only (setup.ts points DATABASE_URL at it): the recipient list is global.
  await db.delete(recipients);
  await db.insert(recipients).values([
    { name: "Anna", email: "anna@example.pl", phone: "+48600100200", emailAll: true, smsCritical: true },
    { name: "Bartek", email: "bartek@example.pl", emailAll: true },
    { name: "Celina", email: "celina@example.pl", digest: true },
    { name: "Dyżur", phone: "+48600100300", smsCritical: true },
  ]);
});

beforeEach(() => {
  mail.clear();
  smsRequests = [];
  smsReply = okSms;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.delete(recipients);
  await closeDb();
});

describe("notifyAlert", () => {
  it("warning → e-mail to every emailAll recipient, no SMS; then nothing on a second run", async () => {
    const alert = await createAlert({ severity: "warning" });

    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", emails: 2, sms: 0 });
    expect(mailTo()).toEqual(["anna@example.pl", "bartek@example.pl"]);
    expect(smsRequests).toHaveLength(0);
    expect((await reload(alert.id)).notifiedSeverity).toBe("warning");
    const m = mail.sent[0]!;
    expect(m.subject).toBe("[WatchWorks] ostrzeżenie: Wiele nieudanych logowań z 203.0.113.9");
    expect(m.text).toContain(`${PUBLIC_URL}/alarmy/${alert.id}`);
    expect(m.text).toContain("Liczba zdarzeń: 40");
    // Displayed in Warsaw time (CEST in May): 09:29 UTC → 11:29.
    expect(m.text).toContain("10.05.2027, 11:29");
    expect(m.html).toContain(`<a href="${PUBLIC_URL}/alarmy/${alert.id}">`);
    expect(m.html).not.toMatch(/<img|<script/);

    mail.clear();
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "already_notified" });
    expect(mail.sent).toHaveLength(0);
    expect(smsRequests).toHaveLength(0);
  });

  it("critical → e-mail and SMS (smsCritical only); escalation from warning notifies again once", async () => {
    const alert = await createAlert({ severity: "warning" });
    await notifyAlert(alert.id, deps());
    mail.clear();

    await db.update(alerts).set({ severity: "critical" }).where(eq(alerts.id, alert.id));
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", emails: 2, sms: 2 });
    expect(mailTo()).toEqual(["anna@example.pl", "bartek@example.pl"]);
    expect(mail.sent[0]!.subject).toMatch(/^\[WatchWorks\] krytyczny: /);
    expect(smsPhones()).toEqual(["48600100200", "48600100300"]);
    const text = smsRequests[0]!.get("message")!;
    expect(text).toBe(`WatchWorks: Wiele nieudanych logowan z 203.0.113.9. ${PUBLIC_URL}/alarmy/${alert.id}`);
    expect(smsRequests[0]!.get("idx")).toMatch(/^[0-9a-f]{64}$/);
    expect(smsRequests[0]!.get("check_idx")).toBe("1");
    expect((await reload(alert.id)).notifiedSeverity).toBe("critical");

    mail.clear();
    smsRequests = [];
    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "already_notified" });
    expect(mail.sent).toHaveLength(0);
    expect(smsRequests).toHaveLength(0);
  });

  it("does not notify closed or muted alerts, nor a lower severity than already notified", async () => {
    const closed = await createAlert({ state: "closed" });
    expect(await notifyAlert(closed.id, deps())).toMatchObject({ status: "closed" });

    const muted = await createAlert();
    await db.insert(mutes).values({ ruleId: muted.ruleId, groupKey: muted.groupKey, reason: "test", createdBy: "t" });
    expect(await notifyAlert(muted.id, deps())).toMatchObject({ status: "muted" });

    // An expired mute does not count.
    const expired = await createAlert();
    await db.insert(mutes).values({
      ruleId: expired.ruleId,
      groupKey: expired.groupKey,
      until: new Date(NOW.getTime() - 1000),
      reason: "test",
      createdBy: "t",
    });
    expect(await notifyAlert(expired.id, deps())).toMatchObject({ status: "sent" });
    mail.clear();

    const lower = await createAlert({ severity: "notice", notifiedSeverity: "warning" });
    expect(await notifyAlert(lower.id, deps())).toMatchObject({ status: "already_notified" });
    expect(await notifyAlert("00000000-0000-4000-8000-000000000000", deps())).toMatchObject({ status: "missing" });
    expect(mail.sent).toHaveLength(0);
    expect(smsRequests).toHaveLength(0);
    expect((await reload(closed.id)).notifiedSeverity).toBeNull();
    expect((await reload(muted.id)).notifiedSeverity).toBeNull();
  });

  it("a permanent SMS failure (bad token) is logged without the token and does not block e-mail", async () => {
    const logs: string[] = [];
    for (const level of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "));
      });
    }
    smsReply = () => new Response(JSON.stringify({ error: 101, message: `Bad token ${TOKEN}` }), { status: 401 });
    const alert = await createAlert({ severity: "critical" });

    expect(await notifyAlert(alert.id, deps())).toMatchObject({ status: "sent", emails: 2, sms: 0 });
    expect(mail.sent).toHaveLength(2);
    expect((await reload(alert.id)).notifiedSeverity).toBe("critical");
    expect(logs.join("\n")).toMatch(/SMSAPI authorization failed/);
    expect(logs.join("\n")).not.toContain(TOKEN);
    expect(logs.join("\n")).not.toContain("600100200");
  });

  it("a retryable SMS failure fails the job (pg-boss retries) and the retry does not double-send the SMS", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const alert = await createAlert({ severity: "critical" });
    let calls = 0;
    smsReply = () => (++calls === 1 ? new Response("{}", { status: 503 }) : okSms());

    await expect(notifyAlert(alert.id, deps())).rejects.toThrow(/SMSAPI server error/);
    expect((await reload(alert.id)).notifiedSeverity).toBeNull();

    // Retry: the SMS that went through comes back from SMSAPI as a duplicate idx (code 53) – counted as delivered.
    const delivered = new Set(smsRequests.slice(1).map((p) => p.get("idx")));
    smsRequests = [];
    smsReply = () => okSms();
    const sender = createSmsApiClient({
      token: TOKEN,
      fetch: async (url, init) => {
        const body = new URLSearchParams(String(init?.body));
        smsRequests.push(body);
        if (delivered.has(body.get("idx"))) return new Response(JSON.stringify({ error: 53, message: "dup" }), { status: 200 });
        return okSms();
      },
    });
    expect(await notifyAlert(alert.id, { ...deps(), sms: sender })).toMatchObject({ status: "sent", sms: 2 });
    expect((await reload(alert.id)).notifiedSeverity).toBe("critical");
  });

  it("all channels failing permanently leaves the alert unnotified (the sweep tries again)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const alert = await createAlert({ severity: "warning" });
    const broken = createMemoryTransport();
    const { EmailTransportError } = await import("./email");
    broken.failNext(new EmailTransportError("550 no such user", { retryable: false }));
    broken.failNext(new EmailTransportError("550 no such user", { retryable: false }));
    expect(await notifyAlert(alert.id, { ...deps(), email: broken })).toMatchObject({ status: "failed" });
    expect((await reload(alert.id)).notifiedSeverity).toBeNull();
  });
});

describe("buildSmsText", () => {
  const id = "0b6f1a52-3c1e-4d2f-9a7b-1234567890ab";
  const url = `${PUBLIC_URL}/alarmy/${id}`;

  it("transliterates to GSM-7 and fits one SMS, truncating the title but never the URL", () => {
    const title = "Zażółć gęślą jaźń „cytat” – " + "bardzo długi tytuł alarmu ".repeat(10) + "😀";
    const text = buildSmsText(title, url);
    expect(gsm7Length(text)).toBeLessThanOrEqual(160);
    expect([...text].every(isGsm7Char)).toBe(true);
    expect(text.startsWith('WatchWorks: Zazolc gesla jazn "cytat" - bardzo')).toBe(true);
    expect(text.endsWith(`... ${url}`)).toBe(true);
    expect(text).not.toContain("....");
    expect(text).toContain(url);
  });

  it("keeps a short title whole", () => {
    expect(buildSmsText("Krytyczne: logowanie SSH", url)).toBe(`WatchWorks: Krytyczne: logowanie SSH. ${url}`);
  });

  it("counts GSM extension characters as two septets", () => {
    const text = buildSmsText("{[x]}".repeat(40), url);
    expect(gsm7Length(text)).toBeLessThanOrEqual(160);
  });
});

describe("sweepUnnotified", () => {
  it("enqueues open/acknowledged alerts never notified or notified below their severity – not closed, muted or done", async () => {
    const created = {
      fresh: await createAlert({ severity: "warning" }),
      acknowledged: await createAlert({ severity: "notice", state: "acknowledged" }),
      escalated: await createAlert({ severity: "critical", notifiedSeverity: "warning" }),
      done: await createAlert({ severity: "warning", notifiedSeverity: "warning" }),
      doneHigher: await createAlert({ severity: "warning", notifiedSeverity: "critical" }),
      closed: await createAlert({ severity: "critical", state: "closed" }),
      muted: await createAlert({ severity: "critical" }),
    };
    await db
      .insert(mutes)
      .values({ ruleId: created.muted.ruleId, groupKey: created.muted.groupKey, reason: "x", createdBy: "t" });
    const ids = Object.values(created).map((a) => a.id);

    const enqueued: string[] = [];
    await sweepUnnotified(NOW, async (id) => {
      enqueued.push(id);
    });
    const ours = enqueued.filter((id) => ids.includes(id)).sort();
    expect(ours).toEqual([created.fresh.id, created.acknowledged.id, created.escalated.id].sort());

    // Once notified (the handler sets notifiedSeverity), the sweep leaves them alone.
    await db
      .update(alerts)
      .set({ notifiedSeverity: alerts.severity })
      .where(inArray(alerts.id, [created.fresh.id, created.acknowledged.id, created.escalated.id]));
    const again: string[] = [];
    await sweepUnnotified(NOW, async (id) => {
      again.push(id);
    });
    expect(again.filter((id) => ids.includes(id))).toEqual([]);
  });

  it("keeps enqueuing the rest when one enqueue fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await createAlert();
    const b = await createAlert();
    const seen: string[] = [];
    let first = true;
    const result = await sweepUnnotified(NOW, async (id) => {
      if (first) {
        first = false;
        throw new Error("queue down");
      }
      seen.push(id);
    });
    expect(result.failed).toBe(1);
    expect(seen.filter((id) => id === a.id || id === b.id).length).toBeGreaterThanOrEqual(1);
  });
});
