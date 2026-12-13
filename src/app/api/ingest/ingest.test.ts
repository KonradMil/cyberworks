import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, sources, trafficMinutes, trafficTopIps } from "@/db/schema";
import { ingestRateLimiter } from "@/server/ingest/rate-limit";
import { createSource } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { POST as postEvents } from "./events/route";
import { POST as postHeartbeat } from "./heartbeat/route";

afterAll(() => closeDb());
beforeEach(() => ingestRateLimiter.reset());

async function newSource() {
  return createSource({ name: uniq("ingest"), kind: "app", environment: "test" });
}

function request(path: string, key: string | null, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function valid(overrides: Record<string, unknown> = {}) {
  return { id: randomUUID(), occurredAt: new Date().toISOString(), kind: "auth.login.failure", ip: "203.0.113.9", ...overrides };
}

describe("POST /api/ingest/events", () => {
  it("401 without or with a wrong key", async () => {
    let res = await postEvents(request("/api/ingest/events", null, { events: [valid()] }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    res = await postEvents(request("/api/ingest/events", `cw_${"A".repeat(43)}`, { events: [valid()] }));
    expect(res.status).toBe(401);
  });

  it("400 invalid_batch for bad envelope and invalid JSON", async () => {
    const { key } = await newSource();
    let res = await postEvents(request("/api/ingest/events", key, { events: [] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_batch" });
    res = await postEvents(request("/api/ingest/events", key, "{not json"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_batch" });
  });

  it("413 payload_too_large over 1 MiB (declared or actual)", async () => {
    const { key } = await newSource();
    const big = JSON.stringify({ events: [valid({ target: "x".repeat(1024 * 1024) })] });
    let res = await postEvents(request("/api/ingest/events", key, big));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "payload_too_large" });

    // A lying Content-Length is not trusted: the bytes read are counted too.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big));
        controller.close();
      },
    });
    res = await postEvents(
      new Request("http://localhost/api/ingest/events", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-length": "10" },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(res.status).toBe(413);
  });

  it("mixed valid/invalid → per-index results in request order", async () => {
    const { source, key } = await newSource();
    const a = valid();
    const b = valid();
    const dupOfA = { ...a };
    const body = {
      events: [
        { ...valid(), kind: "nope.kind" },
        a,
        { ...valid(), ip: "garbage" },
        b,
        dupOfA,
        "not an object",
      ],
    };
    const res = await postEvents(request("/api/ingest/events", key, body));
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { id?: string; status: string; reason?: string }[] };
    expect(results).toEqual([
      { id: body.events[0] && (body.events[0] as { id: string }).id, status: "rejected", reason: "unknown_kind" },
      { id: a.id, status: "accepted" },
      { id: (body.events[2] as { id: string }).id, status: "rejected", reason: "invalid_ip" },
      { id: b.id, status: "accepted" },
      { id: a.id, status: "duplicate" },
      { status: "rejected", reason: "invalid_entry" },
    ]);
    const rows = await db.select().from(events).where(eq(events.sourceId, source.id));
    expect(rows).toHaveLength(2);
  });

  it("same batch sent twice → second response all duplicate", async () => {
    const { key } = await newSource();
    const body = { events: [valid(), valid()] };
    const first = (await (await postEvents(request("/api/ingest/events", key, body))).json()) as { results: { status: string }[] };
    expect(first.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    const second = (await (await postEvents(request("/api/ingest/events", key, body))).json()) as { results: { status: string }[] };
    expect(second.results.map((r) => r.status)).toEqual(["duplicate", "duplicate"]);
  });

  it("sourceId always comes from the key; a `source` field in the body is invalid_entry", async () => {
    const { source, key } = await newSource();
    const other = await newSource();
    const spoof = valid({ source: other.source.id, sourceId: other.source.id });
    const honest = valid();
    const res = await postEvents(request("/api/ingest/events", key, { events: [spoof, honest] }));
    const { results } = (await res.json()) as { results: { status: string; reason?: string }[] };
    expect(results[0]).toMatchObject({ status: "rejected", reason: "invalid_entry" });
    expect(results[1]).toMatchObject({ status: "accepted" });
    const [row] = await db.select().from(events).where(eq(events.id, honest.id));
    expect(row!.sourceId).toBe(source.id);
    expect(await db.select().from(events).where(eq(events.sourceId, other.source.id))).toHaveLength(0);
  });

  it("http.summary creates a trafficMinutes row", async () => {
    const { source, key } = await newSource();
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString();
    const summary = valid({
      kind: "http.summary",
      ip: null,
      attributes: {
        minute,
        status: { "2xx": 10, "3xx": 1, "4xx": 2, "5xx": 0 },
        counts: { "401": 1, "403": 0, "404": 1, "429": 0 },
        avgMs: 12,
        maxMs: 80,
        topIps: [{ ip: "::ffff:203.0.113.5", requests: 7, errors4xx: 1 }],
      },
    });
    const res = await postEvents(request("/api/ingest/events", key, { events: [summary] }));
    expect(((await res.json()) as { results: { status: string }[] }).results[0]!.status).toBe("accepted");
    const rows = await db
      .select()
      .from(trafficMinutes)
      .where(and(eq(trafficMinutes.sourceId, source.id), eq(trafficMinutes.minute, new Date(minute))));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status2xx: 10, status3xx: 1, status4xx: 2, count401: 1, count404: 1, avgMs: 12, maxMs: 80 });
  });

  function summaryEvent(minute: string, n: { ok: number; avg?: number; requests?: number }) {
    return valid({
      kind: "http.summary",
      ip: null,
      attributes: {
        minute,
        status: { "2xx": n.ok, "3xx": 0, "4xx": 0, "5xx": 0 },
        counts: { "401": 0, "403": 0, "404": 0, "429": 0 },
        avgMs: n.avg ?? 10,
        maxMs: n.avg ?? 10,
        topIps: [{ ip: "203.0.113.77", requests: n.requests ?? 1, errors4xx: 0 }],
      },
    });
  }

  const currentMinute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString();

  it("over-int4 http.summary counters are rejected per event; the rest of the batch is accepted", async () => {
    const { key } = await newSource();
    const minute = currentMinute();
    const body = {
      events: [
        summaryEvent(minute, { ok: 1, requests: 3_000_000_000 }),
        valid(),
        summaryEvent(minute, { ok: 2_147_483_648 }),
        summaryEvent(minute, { ok: 1, avg: 3e9 }),
        summaryEvent(minute, { ok: 5 }),
      ],
    };
    const res = await postEvents(request("/api/ingest/events", key, body));
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { status: string; reason?: string }[] };
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ["rejected", "invalid_entry"],
      ["accepted", undefined],
      ["rejected", "invalid_entry"],
      ["rejected", "invalid_entry"],
      ["accepted", undefined],
    ]);
  });

  it("summaries whose sums exceed int4 saturate at 2147483647 instead of failing", async () => {
    const { source, key } = await newSource();
    const minute = currentMinute();
    const big = 2_000_000_000;
    for (const _ of [1, 2]) {
      const res = await postEvents(request("/api/ingest/events", key, { events: [summaryEvent(minute, { ok: big, requests: big })] }));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { results: { status: string }[] }).results[0]!.status).toBe("accepted");
    }
    const [row] = await db
      .select()
      .from(trafficMinutes)
      .where(and(eq(trafficMinutes.sourceId, source.id), eq(trafficMinutes.minute, new Date(minute))));
    expect(row!.status2xx).toBe(2_147_483_647);
    expect(row!.avgMs).toBe(10);
    const [ip] = await db.select().from(trafficTopIps).where(eq(trafficTopIps.sourceId, source.id));
    expect(ip!.requests).toBe(2_147_483_647);
  });

  it("601st request in a minute → 429 rate_limited with Retry-After", async () => {
    const { key } = await newSource();
    const other = await newSource();
    for (let i = 0; i < 600; i++) {
      const res = await postEvents(request("/api/ingest/events", key, { events: [] }));
      expect(res.status).toBe(400);
    }
    const res = await postEvents(request("/api/ingest/events", key, { events: [valid()] }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited" });
    const retryAfter = Number(res.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    // Other sources are not affected.
    const ok = await postEvents(request("/api/ingest/events", other.key, { events: [valid()] }));
    expect(ok.status).toBe(200);
  });
});

describe("POST /api/ingest/heartbeat", () => {
  it("sets lastSeenAt and agentVersion, adds dropped, stores custom.source.dropped when dropped > 0", async () => {
    const { source, key } = await newSource();
    let res = await postHeartbeat(request("/api/ingest/heartbeat", key, { version: "1.2.3", dropped: 0 }));
    expect(res.status).toBe(200);
    let [row] = await db.select().from(sources).where(eq(sources.id, source.id));
    expect(row!.agentVersion).toBe("1.2.3");
    expect(row!.lastSeenAt).not.toBeNull();
    expect(row!.droppedTotal).toBe(0);
    expect(await db.select().from(events).where(eq(events.sourceId, source.id))).toHaveLength(0);

    res = await postHeartbeat(request("/api/ingest/heartbeat", key, { version: "1.2.4", dropped: 7 }));
    expect(res.status).toBe(200);
    await postHeartbeat(request("/api/ingest/heartbeat", key, { version: "1.2.4", dropped: 3 }));
    [row] = await db.select().from(sources).where(eq(sources.id, source.id));
    expect(row!.agentVersion).toBe("1.2.4");
    expect(row!.droppedTotal).toBe(10);
    const dropped = await db.select().from(events).where(and(eq(events.sourceId, source.id), eq(events.kind, "custom.source.dropped")));
    expect(dropped).toHaveLength(2);
    expect(dropped.map((e) => e.attributes.dropped).sort()).toEqual([3, 7]);
  });

  it("401 without key, 400 for invalid body", async () => {
    const { key } = await newSource();
    expect((await postHeartbeat(request("/api/ingest/heartbeat", null, { version: "1", dropped: 0 }))).status).toBe(401);
    for (const body of [{ version: "1", dropped: -1 }, { version: "1" }, { version: 1, dropped: 0 }, { version: "1", dropped: 0, x: 1 }, "{bad"]) {
      const res = await postHeartbeat(request("/api/ingest/heartbeat", key, body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_batch" });
    }
  });
});
