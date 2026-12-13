import { between, eq, ne } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db/client";
import { alerts, recipients, ruleSettings, sources, trafficTopIps } from "@/db/schema";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { digestWindow, sendDigest } from "./digest";
import { createMemoryTransport, EmailTransportError } from "./email";

const HOUR = 3_600_000;
const PUBLIC_URL = "https://watchworks.example.pl";

describe("digestWindow (Europe/Warsaw, DST-aware)", () => {
  it("2027-10-31 (CEST → CET): from 30.10 07:00 CEST to 31.10 07:00 CET = 25 h", () => {
    const { start, end } = digestWindow(new Date("2027-10-31T06:00:00Z"));
    expect(end.toISOString()).toBe("2027-10-31T06:00:00.000Z");
    expect(start.toISOString()).toBe("2027-10-30T05:00:00.000Z");
    expect(end.getTime() - start.getTime()).toBe(25 * HOUR);
  });

  it("2027-03-28 (CET → CEST): from 27.03 07:00 CET to 28.03 07:00 CEST = 23 h", () => {
    const { start, end } = digestWindow(new Date("2027-03-28T05:00:00Z"));
    expect(end.toISOString()).toBe("2027-03-28T05:00:00.000Z");
    expect(start.toISOString()).toBe("2027-03-27T06:00:00.000Z");
    expect(end.getTime() - start.getTime()).toBe(23 * HOUR);
  });

  it("an ordinary day is 24 h; a late run keeps the same window; a run before 07:00 takes the previous one", () => {
    const normal = digestWindow(new Date("2027-06-15T05:00:00Z"));
    expect(normal.start.toISOString()).toBe("2027-06-14T05:00:00.000Z");
    expect(normal.end.toISOString()).toBe("2027-06-15T05:00:00.000Z");

    const late = digestWindow(new Date("2027-10-31T09:41:00Z"));
    expect(late.end.toISOString()).toBe("2027-10-31T06:00:00.000Z");
    expect(late.start.toISOString()).toBe("2027-10-30T05:00:00.000Z");

    // 06:59 local on 31.10 (CET) → window ending 30.10 07:00 CEST.
    const early = digestWindow(new Date("2027-10-31T05:59:00Z"));
    expect(early.end.toISOString()).toBe("2027-10-30T05:00:00.000Z");
    expect(early.start.toISOString()).toBe("2027-10-29T05:00:00.000Z");
  });
});

describe("sendDigest", () => {
  // The 25-hour day: the scheduled run at 07:00 CET on 2027-10-31.
  const NOW = new Date("2027-10-31T06:00:05Z");
  const START = new Date("2027-10-30T05:00:00Z");
  const END = new Date("2027-10-31T06:00:00Z");
  const mail = createMemoryTransport();
  let sourceId = "";
  const titles = {
    before: uniq("Przed oknem"),
    first: uniq("Pierwszy w oknie"),
    last: uniq("Ostatni w oknie"),
    after: uniq("Po oknie"),
    closed: uniq("Zamknięty w oknie"),
  };

  async function alert(title: string, firstSeenAt: Date, over: Partial<typeof alerts.$inferInsert> = {}) {
    await db.insert(alerts).values({
      ruleId: uniq("digest-rule"),
      groupKey: "k",
      severity: "warning",
      state: "open",
      title,
      reason: "Powód.",
      firstSeenAt,
      lastSeenAt: firstSeenAt,
      eventCount: 3,
      ...over,
    });
  }

  beforeAll(async () => {
    // Test database only: a clean slate for the global lists (open alerts, recipients).
    await db.update(alerts).set({ state: "closed" }).where(ne(alerts.state, "closed"));
    // Earlier runs of this file (the test database persists) left alerts in this window.
    await db.delete(alerts).where(between(alerts.firstSeenAt, new Date(START.getTime() - HOUR), new Date(END.getTime() + HOUR)));
    await db.delete(recipients);
    await db.insert(recipients).values([
      { name: "Anna", email: "anna@example.pl", digest: true },
      { name: "Bartek", email: "bartek@example.pl", emailAll: true },
      { name: "Bez adresu", phone: "+48600100200", digest: true },
    ]);

    // One millisecond before the window, its first and last instant, and its end (belongs to the next digest).
    await alert(titles.before, new Date(START.getTime() - 1), { severity: "critical" });
    await alert(titles.first, START);
    await alert(titles.last, new Date(END.getTime() - 1));
    await alert(titles.after, END);
    await alert(titles.closed, new Date(START.getTime() + HOUR), { state: "closed" });

    const silent = await createSource({ name: uniq("cichy"), kind: "app", environment: "test", expectedIntervalSeconds: 60 });
    sourceId = silent.source.id;
    await db.update(sources).set({ lastSeenAt: new Date(NOW.getTime() - 10 * 60_000) }).where(eq(sources.id, sourceId));
    const minute = (at: Date) => new Date(Math.floor(at.getTime() / 60_000) * 60_000);
    await db.insert(trafficTopIps).values([
      // Inside the window (its first minute, and in the extra DST hour).
      { sourceId, minute: START, ip: "198.51.100.7", requests: 9000, errors4xx: 8000 },
      { sourceId, minute: minute(new Date(END.getTime() - 30 * 60_000)), ip: "198.51.100.7", requests: 1000, errors4xx: 900 },
      { sourceId, minute: minute(new Date(START.getTime() + 2 * HOUR)), ip: "2001:db8::42", requests: 7000, errors4xx: 7000 },
      // Outside: the minute before the window and the window's end.
      { sourceId, minute: new Date(START.getTime() - 60_000), ip: "203.0.113.200", requests: 99_999, errors4xx: 99_999 },
      { sourceId, minute: END, ip: "203.0.113.201", requests: 99_999, errors4xx: 99_999 },
    ]);
  });

  beforeEach(() => mail.clear());

  afterAll(async () => {
    await db.delete(trafficTopIps).where(eq(trafficTopIps.sourceId, sourceId));
    await db.delete(recipients);
    await closeDb();
  });

  it("sends one e-mail per digest recipient covering exactly the Warsaw 07:00–07:00 window (25 h)", async () => {
    const result = await sendDigest({ now: NOW, email: mail, publicUrl: PUBLIC_URL });
    expect(result).toMatchObject({ status: "sent", emails: 1 });
    expect(mail.sent).toHaveLength(1);
    const m = mail.sentTo("anna@example.pl")[0]!;
    expect(m.subject).toBe("[WatchWorks] Podsumowanie z 31.10.2027");
    const text = m.text;
    expect(text).toContain("za okres 30.10.2027, 07:00 – 31.10.2027, 07:00");

    const [openPart, rest] = text.split("Nowe alarmy w tym okresie");
    // Open: everything not closed that existed at the end of the window.
    expect(openPart).toContain(titles.before);
    expect(openPart).toContain(titles.first);
    expect(openPart).toContain(titles.last);
    expect(openPart).not.toContain(titles.after);
    expect(openPart).not.toContain(titles.closed);
    expect(openPart).toContain("Otwarte alarmy (liczba: 3)");
    // Critical first.
    expect(openPart!.indexOf(titles.before)).toBeLessThan(openPart!.indexOf(titles.first));

    const [newPart, afterNew] = rest!.split("Milczące źródła");
    expect(newPart).toContain("(liczba: 3)");
    expect(newPart).toContain(titles.first);
    expect(newPart).toContain(titles.last);
    expect(newPart).toContain(titles.closed);
    expect(newPart).not.toContain(titles.before);
    expect(newPart).not.toContain(titles.after);

    const [silentPart, ipPart] = afterNew!.split("Adresy IP");
    const [silentSource] = await db.select().from(sources).where(eq(sources.id, sourceId));
    expect(silentPart).toContain(silentSource!.name);
    expect(ipPart).toMatch(/198\.51\.100\.7 – błędy 4xx: 8900, żądania: 10000\n- 2001:db8::42 – błędy 4xx: 7000/);
    expect(ipPart).not.toContain("203.0.113.20");

    expect(text).toContain(`${PUBLIC_URL}/alarmy/`);
    expect(m.html).toContain("<a href=");
    expect(m.html).not.toMatch(/<img|<script/);
  });

  it("judges silent sources with the stored source-silent multiplier, not the default", async () => {
    const [saved] = await db.select().from(ruleSettings).where(eq(ruleSettings.ruleId, "source-silent"));
    const [silentSource] = await db.select().from(sources).where(eq(sources.id, sourceId));
    const silentPart = (text: string) => text.split("Milczące źródła")[1]!.split("Adresy IP")[0]!;
    try {
      // 10 min without a report at a 60 s interval: silent at 3×, not at 20×.
      await db
        .insert(ruleSettings)
        .values({ ruleId: "source-silent", params: { intervalMultiplier: 20 } })
        .onConflictDoUpdate({ target: ruleSettings.ruleId, set: { params: { intervalMultiplier: 20 } } });
      await sendDigest({ now: NOW, email: mail, publicUrl: PUBLIC_URL });
      expect(silentPart(mail.sentTo("anna@example.pl")[0]!.text)).not.toContain(silentSource!.name);
    } finally {
      if (saved) await db.update(ruleSettings).set(saved).where(eq(ruleSettings.ruleId, "source-silent"));
      else await db.delete(ruleSettings).where(eq(ruleSettings.ruleId, "source-silent"));
    }
  });

  it("skips sending when nobody has the digest", async () => {
    const saved = await db.select().from(recipients);
    await db.update(recipients).set({ digest: false });
    try {
      expect(await sendDigest({ now: NOW, email: mail, publicUrl: PUBLIC_URL })).toMatchObject({ status: "no_recipients" });
      expect(mail.sent).toHaveLength(0);
    } finally {
      for (const r of saved) await db.update(recipients).set({ digest: r.digest }).where(eq(recipients.id, r.id));
    }
  });

  it("throws on a retryable SMTP failure (pg-boss retries) and only logs a permanent one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mail.failNext(new EmailTransportError("421 try later", { retryable: true }));
    await expect(sendDigest({ now: NOW, email: mail, publicUrl: PUBLIC_URL })).rejects.toThrow(/421/);

    mail.failNext(new EmailTransportError("550 no such user", { retryable: false }));
    expect(await sendDigest({ now: NOW, email: mail, publicUrl: PUBLIC_URL })).toMatchObject({ status: "failed", emails: 0 });
    vi.restoreAllMocks();
  });
});
