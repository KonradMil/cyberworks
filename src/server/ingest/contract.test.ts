import { describe, expect, it } from "vitest";
import { severity as severityEnum } from "@/db/schema";
import {
  ATTRIBUTES_MAX_BYTES,
  BATCH_MAX_EVENTS,
  EVENT_KINDS,
  SEVERITIES,
  isKnownKind,
  parseBatch,
  type NormalisedEvent,
  type RejectReason,
} from "./contract";

const NOW = new Date("2026-12-13T12:00:00.000Z");
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

function ev(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: uuid(), occurredAt: "2026-12-13T11:59:00.000Z", kind: "auth.login.failure", ...overrides };
}

function parse(body: unknown) {
  const result = parseBatch(body, NOW);
  if ("error" in result) throw new Error(`unexpected batch error: ${result.error}`);
  return result;
}

/** Parses a one-event batch and returns its single rejection reason (or fails). */
function rejectOne(event: unknown): RejectReason {
  const { events, rejected } = parse({ events: [event] });
  expect(events).toHaveLength(0);
  expect(rejected).toHaveLength(1);
  return rejected[0]!.reason;
}

function acceptOne(event: unknown): NormalisedEvent {
  const { events, rejected } = parse({ events: [event] });
  expect(rejected).toEqual([]);
  expect(events).toHaveLength(1);
  return events[0]!;
}

const httpSummary = (over: Record<string, unknown> = {}) => ({
  minute: "2026-12-13T11:58:00Z",
  status: { "2xx": 120, "3xx": 4, "4xx": 9, "5xx": 0 },
  counts: { "401": 2, "403": 1, "404": 6, "429": 0 },
  avgMs: 42,
  maxMs: 910,
  topIps: [{ ip: "::FFFF:203.0.113.9", requests: 80, errors4xx: 3 }],
  ...over,
});

describe("constants", () => {
  it("SEVERITIES match the database enum", () => {
    expect([...SEVERITIES]).toEqual(severityEnum.enumValues);
  });

  it("lists the frozen event kinds", () => {
    expect(EVENT_KINDS).toEqual([
      "auth.login.success",
      "auth.login.failure",
      "auth.lockout",
      "auth.token.rejected",
      "auth.role.changed",
      "auth.admin.granted",
      "webhook.signature.invalid",
      "data.export",
      "http.summary",
      "http.suspicious_path",
      "ssh.login.success",
      "ssh.login.failure",
      "ssh.sftp.login.success",
      "ssh.sftp.login.failure",
      "vpn.session.start",
      "vpn.session.end",
      "crowdsec.decision",
      "panel.login",
      "panel.setting.changed",
    ]);
    expect(BATCH_MAX_EVENTS).toBe(500);
    expect(ATTRIBUTES_MAX_BYTES).toBe(4096);
  });

  it("recognises custom kinds", () => {
    expect(isKnownKind("custom.backup.done")).toBe(true);
    expect(isKnownKind("custom.")).toBe(false);
    expect(isKnownKind("custom.Backup")).toBe(false);
    expect(isKnownKind("custom.1x")).toBe(false);
    expect(isKnownKind(`custom.a${"b".repeat(62)}`)).toBe(true);
    expect(isKnownKind(`custom.a${"b".repeat(63)}`)).toBe(false);
    expect(isKnownKind("auth.login")).toBe(false);
  });
});

describe("parseBatch – envelope", () => {
  it.each([
    ["null", null],
    ["a string", "events"],
    ["a bare array", [ev()]],
    ["an object without events", {}],
    ["events not an array", { events: { 0: ev() } }],
    ["an empty batch", { events: [] }],
    ["501 events", { events: Array.from({ length: 501 }, () => ev()) }],
    ["unknown envelope field", { events: [ev()], source: "x" }],
  ])("rejects %s as invalid_batch", (_label, body) => {
    expect(parseBatch(body, NOW)).toEqual({ error: "invalid_batch" });
  });

  it("accepts exactly 500 events", () => {
    const { events, rejected } = parse({ events: Array.from({ length: 500 }, () => ev()) });
    expect(events).toHaveLength(500);
    expect(rejected).toEqual([]);
  });
});

describe("parseBatch – a valid mixed batch", () => {
  it("normalises every event and keeps order", () => {
    const loginId = uuid();
    const { events, rejected } = parse({
      events: [
        ev({
          id: loginId.toUpperCase(),
          occurredAt: "2026-12-13T11:59:30Z",
          kind: "auth.login.success",
          severity: "notice",
          ip: "::ffff:10.0.0.1",
          userAgent: "Mozilla/5.0",
          actor: { sub: "user-123", role: "owner" },
          target: "/login",
          attributes: { method: "oidc", nested: { ok: true, list: [1, 2] } },
        }),
        ev({ kind: "http.summary", ip: "2001:DB8::1", attributes: httpSummary() }),
        ev({ kind: "data.export", attributes: { records: 1200, format: "csv" } }),
        ev({ kind: "crowdsec.decision", ip: "198.51.100.4", attributes: { scenario: "ssh-bf", duration: "4h", origin: "crowdsec" } }),
        ev({ kind: "ssh.login.failure", actor: { name: "root", key: "A".repeat(64) } }),
        ev({ kind: "custom.backup.done" }),
      ],
    });
    expect(rejected).toEqual([]);
    expect(events.map((e) => e.kind)).toEqual([
      "auth.login.success",
      "http.summary",
      "data.export",
      "crowdsec.decision",
      "ssh.login.failure",
      "custom.backup.done",
    ]);
    expect(events[0]).toEqual({
      id: loginId,
      occurredAt: new Date("2026-12-13T11:59:30Z"),
      kind: "auth.login.success",
      severity: "notice",
      ip: "10.0.0.1",
      userAgent: "Mozilla/5.0",
      actorSub: "user-123",
      actorKey: null,
      actorRole: "owner",
      actorName: null,
      target: "/login",
      attributes: { method: "oidc", nested: { ok: true, list: [1, 2] } },
    } satisfies NormalisedEvent);
    expect(events[1]!.ip).toBe("2001:db8::1");
    expect(events[1]!.attributes).toEqual(
      httpSummary({ topIps: [{ ip: "203.0.113.9", requests: 80, errors4xx: 3 }] }),
    );
    expect(events[4]).toMatchObject({ actorName: "root", actorKey: "a".repeat(64), actorSub: null });
  });

  it("defaults severity to info and missing optionals to null / {}", () => {
    expect(acceptOne(ev())).toMatchObject({
      severity: "info",
      ip: null,
      userAgent: null,
      actorSub: null,
      actorKey: null,
      actorRole: null,
      actorName: null,
      target: null,
      attributes: {},
    });
  });

  it("treats explicit nulls on optional fields as absent", () => {
    expect(
      acceptOne(ev({ severity: null, ip: null, userAgent: null, actor: null, target: null, attributes: null })),
    ).toMatchObject({ severity: "info", ip: null, actorSub: null, attributes: {} });
    expect(acceptOne(ev({ actor: { sub: null, key: null, role: "admin", name: null } }))).toMatchObject({
      actorRole: "admin",
      actorSub: null,
    });
  });

  it("accepts well-formed non-ASCII text", () => {
    expect(acceptOne(ev({ userAgent: "Zażółć 🦊", attributes: { note: "gęś 🦊" } })).userAgent).toBe("Zażółć 🦊");
  });

  it("accepts every listed kind an external source may send", () => {
    for (const kind of EVENT_KINDS.filter((k) => !k.startsWith("panel."))) {
      const attributes =
        kind === "http.summary"
          ? httpSummary()
          : kind === "data.export"
            ? { records: 1 }
            : kind === "crowdsec.decision"
              ? { scenario: "x", duration: 60, origin: "crowdsec" }
              : {};
      expect(acceptOne(ev({ kind, attributes })).kind).toBe(kind);
    }
  });
});

describe("parseBatch – per-event rejections", () => {
  it("rejects only the bad entries and reports index and id", () => {
    const badId = uuid();
    const { events, rejected } = parse({
      events: [ev(), ev({ id: badId, kind: "auth.nope" }), ev(), "not an object"],
    });
    expect(events).toHaveLength(2);
    expect(rejected).toEqual([
      { index: 1, id: badId, reason: "unknown_kind" },
      { index: 3, reason: "invalid_entry" },
    ]);
  });

  describe("invalid_entry", () => {
    it.each([
      ["unknown top-level field", ev({ email: "a@b.pl" })],
      ["unknown actor field", ev({ actor: { sub: "x", email: "a@b.pl" } })],
      ["missing id", { occurredAt: "2026-12-13T11:59:00Z", kind: "auth.login.failure" }],
      ["non-uuid id", ev({ id: "123" })],
      ["missing kind", { id: uuid(), occurredAt: "2026-12-13T11:59:00Z" }],
      ["non-string kind", ev({ kind: 7 })],
      ["missing occurredAt", { id: uuid(), kind: "auth.login.failure" }],
      ["unknown severity", ev({ severity: "high" })],
      ["non-string ip", ev({ ip: 167772161 })],
      ["attributes as array", ev({ attributes: [1] })],
      ["attributes as string", ev({ attributes: "x" })],
      ["actor.key not hex", ev({ actor: { key: "z".repeat(64) } })],
      ["actor.key too short", ev({ actor: { key: "a".repeat(63) } })],
      ["NUL in a string", ev({ target: "/a\u0000b" })],
      ["NUL inside attributes", ev({ attributes: { note: "a\u0000b" } })],
      ["lone surrogate inside attributes", ev({ attributes: { note: "\ud800" } })],
      ["lone low surrogate in a key", ev({ attributes: { ["a\udc00"]: 1 } })],
      ["lone surrogate in userAgent", ev({ userAgent: "x\udfff" })],
      ["overlong userAgent", ev({ userAgent: "u".repeat(1025) })],
      ["data.export without records", ev({ kind: "data.export", attributes: { format: "csv" } })],
      ["data.export with fractional records", ev({ kind: "data.export", attributes: { records: 1.5 } })],
      ["crowdsec.decision without scenario", ev({ kind: "crowdsec.decision", attributes: { duration: "4h", origin: "crowdsec" } })],
      ["crowdsec.decision without duration", ev({ kind: "crowdsec.decision", attributes: { scenario: "x", origin: "crowdsec" } })],
      ["crowdsec.decision without origin", ev({ kind: "crowdsec.decision", attributes: { scenario: "x", duration: "4h" } })],
      ["crowdsec.decision with overlong origin", ev({ kind: "crowdsec.decision", attributes: { scenario: "x", duration: "4h", origin: "o".repeat(33) } })],
      ["http.summary missing status", ev({ kind: "http.summary", attributes: httpSummary({ status: undefined }) })],
      ["http.summary extra field", ev({ kind: "http.summary", attributes: httpSummary({ body: "x" }) })],
      [
        "http.summary negative count",
        ev({ kind: "http.summary", attributes: httpSummary({ counts: { 401: -1, 403: 0, 404: 0, 429: 0 } }) }),
      ],
      [
        "http.summary with 21 topIps",
        ev({
          kind: "http.summary",
          attributes: httpSummary({
            topIps: Array.from({ length: 21 }, (_, i) => ({ ip: `10.0.0.${i}`, requests: 1, errors4xx: 0 })),
          }),
        }),
      ],
      [
        "http.summary with a garbage topIps ip",
        ev({ kind: "http.summary", attributes: httpSummary({ topIps: [{ ip: "nope", requests: 1, errors4xx: 0 }] }) }),
      ],
    ])("%s", (_label, event) => {
      expect(rejectOne(event)).toBe("invalid_entry");
    });
  });

  describe("unknown_kind", () => {
    it.each(["auth.unknown", "custom.", "custom.Backup", "CUSTOM.x", ""])("%j", (kind) => {
      expect(rejectOne(ev({ kind }))).toBe("unknown_kind");
    });

    it.each(["panel.login", "panel.setting.changed", "custom.source.dropped", "custom.source.other"])(
      "rejects %s, reserved for the centre's own source, as reserved_kind",
      (kind) => {
        expect(rejectOne(ev({ kind }))).toBe("reserved_kind");
      },
    );

    it("custom.serverworks.* only from the source named serverworks; reserved_kind from any other", () => {
      const event = () => ev({ kind: "custom.serverworks.deploy.failed", severity: "critical", target: "shop.example.com" });
      for (const name of [undefined, "bookworks", "serverworks-2", "ServerWorks"]) {
        const result = parseBatch({ events: [event()] }, NOW, name);
        expect(result, String(name)).toMatchObject({ events: [], rejected: [{ index: 0, reason: "reserved_kind" }] });
      }
      const own = parseBatch({ events: [event()] }, NOW, "serverworks");
      expect(own).toMatchObject({ rejected: [], events: [{ kind: "custom.serverworks.deploy.failed", severity: "critical" }] });
      // Other custom kinds stay open to every source, ServerWorks' look-alikes included.
      expect(acceptOne(ev({ kind: "custom.serverworksx.deploy" })).kind).toBe("custom.serverworksx.deploy");
    });

    it("still accepts custom kinds that merely start like the reserved space", () => {
      expect(acceptOne(ev({ kind: "custom.sources.sync" })).kind).toBe("custom.sources.sync");
      expect(acceptOne(ev({ kind: "custom.panelist" })).kind).toBe("custom.panelist");
    });

    it("accepts custom.backup.done", () => {
      expect(acceptOne(ev({ kind: "custom.backup.done" })).kind).toBe("custom.backup.done");
    });
  });

  describe("invalid_time", () => {
    it("rejects an event 8 days old", () => {
      expect(rejectOne(ev({ occurredAt: "2026-12-05T12:00:00Z" }))).toBe("invalid_time");
    });

    it("accepts exactly 7 days old and exactly 5 minutes ahead", () => {
      expect(acceptOne(ev({ occurredAt: "2026-12-06T12:00:00Z" })).occurredAt).toEqual(
        new Date("2026-12-06T12:00:00Z"),
      );
      acceptOne(ev({ occurredAt: "2026-12-13T12:05:00Z" }));
    });

    it("rejects more than 5 minutes in the future", () => {
      expect(rejectOne(ev({ occurredAt: "2026-12-13T12:05:00.001Z" }))).toBe("invalid_time");
    });

    it.each(["2026-12-13T11:59:00", "2026-12-13T12:59:00+01:00", "yesterday", "2026-13-01T00:00:00Z", ""])(
      "rejects non-UTC or malformed %j",
      (occurredAt) => {
        expect(rejectOne(ev({ occurredAt }))).toBe("invalid_time");
      },
    );
  });

  describe("invalid_ip", () => {
    it.each(["not-an-ip", "10.0.0.256", "fe80::1%eth0", ""])("%j", (ip) => {
      expect(rejectOne(ev({ ip }))).toBe("invalid_ip");
    });

    it("normalises mapped and uppercase addresses", () => {
      expect(acceptOne(ev({ ip: "::ffff:10.0.0.1" })).ip).toBe("10.0.0.1");
      expect(acceptOne(ev({ ip: "2001:DB8:0::1" })).ip).toBe("2001:db8::1");
    });
  });

  describe("forbidden_attribute", () => {
    it("rejects a nested key with any casing", () => {
      expect(rejectOne(ev({ attributes: { user: { Password: "x" } } }))).toBe("forbidden_attribute");
    });

    it.each(["password", "passwd", "secret", "token", "authorization", "cookie", "email", "e-mail", "session"])(
      "rejects %s at any depth and casing",
      (key) => {
        expect(rejectOne(ev({ attributes: { [key]: "x" } }))).toBe("forbidden_attribute");
        expect(rejectOne(ev({ attributes: { [key.toUpperCase()]: "x" } }))).toBe("forbidden_attribute");
        expect(rejectOne(ev({ attributes: { a: [{ b: { [key]: null } }] } }))).toBe("forbidden_attribute");
      },
    );

    it("rejects a __proto__ key carrying a secret (JSON.parse input)", () => {
      const event = JSON.parse(
        `{"id":"${uuid()}","occurredAt":"2026-12-13T11:59:00Z","kind":"custom.x","attributes":{"__proto__":{"token":"x"}}}`,
      );
      expect(rejectOne(event)).toBe("forbidden_attribute");
    });

    it.each([
      "access_token",
      "user_email",
      "sessionId",
      "apiKey",
      "X-Api-Key",
      "api_key",
      "tokenType",
      "sessionCount",
      "pass_word",
      "userPwd",
      "auth.header",
      "bearer token",
      "otp",
      "OTPCode",
      "mailAddress",
      "e_mail",
      "XMLSecret",
      "clientSecret2",
      // Plurals: a trailing "s" / "es" is stripped before the word check.
      "emails",
      "user_emails",
      "tokens",
      "refreshTokens",
      "passwords",
      "cookies",
      "secrets",
      "sessions",
      "sessions_total",
      "otps",
      "apiKeys",
      "passwdes",
    ])("rejects %j by its words (ruling R8)", (key) => {
      expect(rejectOne(ev({ attributes: { [key]: "x" } }))).toBe("forbidden_attribute");
      expect(rejectOne(ev({ attributes: { outer: [{ [key]: 1 }] } }))).toBe("forbidden_attribute");
    });

    it("keeps ordinary keys allowed", () => {
      const attributes = {
        records: 1,
        scenario: "ssh-bf",
        method: "oidc",
        duration: "4h",
        format: "csv",
        credentialType: "bearer",
        author: "x",
        mailbox: "inbox",
        oauthProvider: "google",
        addresses: 2,
        statuses: ["ok"],
        topIps: [],
      };
      expect(acceptOne(ev({ attributes })).attributes).toEqual(attributes);
    });
  });

  describe("attributes_too_large", () => {
    it("rejects 5 KiB of attributes", () => {
      expect(rejectOne(ev({ attributes: { blob: "x".repeat(5 * 1024) } }))).toBe("attributes_too_large");
    });

    it("measures UTF-8 bytes, not characters", () => {
      // {"b":"…"} = 8 bytes of JSON around the string.
      expect(acceptOne(ev({ attributes: { b: "x".repeat(4096 - 8) } })).attributes).toBeDefined();
      expect(rejectOne(ev({ attributes: { b: "x".repeat(4096 - 7) } }))).toBe("attributes_too_large");
      expect(rejectOne(ev({ attributes: { b: "ż".repeat(2100) } }))).toBe("attributes_too_large");
    });

    it("survives absurdly deep nesting without crashing", () => {
      let deep: Record<string, unknown> = {};
      for (let i = 0; i < 100_000; i++) deep = { a: deep };
      expect(["attributes_too_large", "invalid_entry"]).toContain(rejectOne(ev({ attributes: deep })));
    });
  });

  it("never throws on hostile input", () => {
    const weird: unknown[] = [
      null,
      undefined,
      42,
      [],
      { id: {} },
      Object.create(null),
      ev({ actor: "root" }),
      ev({ actor: [] }),
      ev({ occurredAt: 1734090000000 }),
      ev({ attributes: { n: 10n } }),
    ];
    const { events, rejected } = parse({ events: weird });
    expect(events).toEqual([]);
    expect(rejected.map((r) => r.index)).toEqual(weird.map((_, i) => i));
  });
});
