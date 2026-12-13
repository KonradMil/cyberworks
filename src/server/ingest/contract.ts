/**
 * The frozen ingest contract (`POST /api/ingest/events`). Node and Laravel packages and the server agent send
 * exactly this shape; changing it breaks every source, so additions must stay backwards compatible.
 *
 * Request body (JSON): `{ "events": [ IngestEvent, ... ] }` with 1–500 events and no other top-level field.
 * Anything else (not an object, a bare array, no/empty/oversized `events`, extra envelope fields) is
 * `{ error: "invalid_batch" }` and nothing is accepted. Otherwise each event is accepted or rejected on its own
 * and rejected events carry their index in `events` (and their `id` when it was a valid UUID).
 *
 * Event rules (first failing check wins, in this order):
 * 1. `invalid_entry` – not an object, unknown field (top level or in `actor`), wrong types, `id` not a UUID,
 *    `severity` outside {@link SEVERITIES}, `actor.key` not 64 hex chars, over-long strings, strings with NUL or
 *    unpaired surrogates (Postgres rejects them), `attributes` not a plain JSON object.
 * 2. `unknown_kind` – `kind` neither in {@link EVENT_KINDS} nor `custom.<name>` ({@link CUSTOM_KIND_PATTERN}).
 *    `reserved_kind` – `panel.*` or `custom.source.*`, written only by CyberWorks itself ({@link isReservedKind}),
 *    or `custom.serverworks.*` sent by any source not named `serverworks` ({@link isReservedForSource}).
 * 3. `invalid_time` – `occurredAt` not ISO 8601 UTC with `Z`, older than 7 days or more than 5 minutes ahead.
 * 4. `invalid_ip` – `ip` is not a plain IPv4/IPv6 address (see {@link normaliseIp}).
 * 5. `forbidden_attribute` – any key in `attributes`, at any depth, contains a word from
 *    {@link FORBIDDEN_ATTRIBUTE_WORDS} (see {@link isForbiddenAttributeKey}).
 * 6. `attributes_too_large` – UTF-8 byte length of `JSON.stringify(attributes)` exceeds 4096.
 * 7. `invalid_entry` – kind-specific attributes: `http.summary` (strict, see {@link httpSummarySchema}),
 *    `data.export` (`records` integer ≥ 0), `crowdsec.decision` (`scenario` string, `duration` Go duration
 *    string like `"4h"` or integer seconds, `origin` string ≤ 32 chars – CrowdSec's decision origin, e.g.
 *    `"crowdsec"` for local detections, `"CAPI"` / `"lists"` for community blocklists; rules count only local ones).
 *
 * Account identity: `actor.key` (HMAC of the normalised e-mail) should be sent on every login event the source can
 * compute it for – including `auth.login.success`, next to `actor.sub`. Pre-authentication failures carry only the
 * key, so the key on the success is what links "success after a series of failures" to the same account.
 *
 * Optional fields may be omitted or sent as `null` (same meaning). Omitted `severity` means `info`.
 * The ingest source is taken from the API key, never from the body.
 */
import { z } from "zod";
import { normaliseIp } from "./ip";

export const SEVERITIES = ["info", "notice", "warning", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const EVENT_KINDS = [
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
] as const;
export type KnownEventKind = (typeof EVENT_KINDS)[number];

export const CUSTOM_KIND_PATTERN = /^custom\.[a-z][a-z0-9_.]{0,62}$/;

export const BATCH_MAX_EVENTS = 500;
export const ATTRIBUTES_MAX_BYTES = 4096;
export const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_EVENT_FUTURE_MS = 5 * 60 * 1000;
export const HTTP_SUMMARY_MAX_TOP_IPS = 20;

/**
 * Words that mark an attribute key as a likely carrier of secrets or e-mails (ruling R8).
 *
 * Rule: every attribute key, at any depth, is split into lowercase words on camelCase and letter→digit boundaries and on `_`, `-`,
 * `.` and whitespace. The key is rejected (`forbidden_attribute`) when any word, any run of up to three adjacent
 * words joined together (`X-Api-Key` → `apikey`), or the whole key with separators removed (`pass_word` →
 * `password`) is in this set – each also with a trailing `s` or `es` removed, so plurals count (`emails`, `tokens`,
 * `cookies`, `sessions`, `apiKeys`). So `access_token`, `user_email`, `sessionId`, `apiKey` and `X-Api-Key` are rejected,
 * and so are harmless-looking keys such as `tokenType` or `sessionCount`: sources must pick neutral names
 * (e.g. `credentialType`). Whole words only: `records`, `author`, `mailbox`, `oauthProvider` stay allowed.
 */
export const FORBIDDEN_ATTRIBUTE_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "authorization",
  "auth",
  "cookie",
  "email",
  "mail",
  "session",
  "apikey",
  "bearer",
  "otp",
]);

const MAX_JOINED_WORDS = 3;

/** Lowercase words of an attribute key: `XMLHttpToken_v2` → `xml`, `http`, `token`, `v`, `2`. */
export function attributeKeyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_.\-]+/)
    .filter((word) => word.length > 0);
}

/** The word itself or its singular (a trailing `s` / `es` removed) is a forbidden word. */
function isForbiddenWord(word: string): boolean {
  return (
    FORBIDDEN_ATTRIBUTE_WORDS.has(word) ||
    (word.endsWith("s") && FORBIDDEN_ATTRIBUTE_WORDS.has(word.slice(0, -1))) ||
    (word.endsWith("es") && FORBIDDEN_ATTRIBUTE_WORDS.has(word.slice(0, -2)))
  );
}

/** True when the key matches {@link FORBIDDEN_ATTRIBUTE_WORDS} under the word rule described there. */
export function isForbiddenAttributeKey(key: string): boolean {
  const words = attributeKeyWords(key);
  if (isForbiddenWord(words.join(""))) return true;
  for (let i = 0; i < words.length; i++) {
    let joined = "";
    for (let j = i; j < Math.min(words.length, i + MAX_JOINED_WORDS); j++) {
      joined += words[j];
      if (isForbiddenWord(joined)) return true;
    }
  }
  return false;
}

export type RejectReason =
  | "invalid_entry"
  | "unknown_kind"
  | "reserved_kind"
  | "invalid_time"
  | "invalid_ip"
  | "attributes_too_large"
  | "forbidden_attribute";

/** An event as sent by a source (documentation type; `parseBatch` validates `unknown`). */
export type IngestEvent = {
  id: string;
  occurredAt: string;
  kind: string;
  severity?: Severity;
  ip?: string;
  userAgent?: string;
  actor?: { sub?: string; key?: string; role?: string; name?: string };
  target?: string;
  attributes?: Record<string, unknown>;
};

/** A validated event, shaped for `events` inserts (Task 4 adds `sourceId`, `receivedAt`, `country`, `asn`). */
export type NormalisedEvent = {
  /** Lowercase UUID. */
  id: string;
  occurredAt: Date;
  kind: string;
  severity: Severity;
  /** Normalised by {@link normaliseIp}. */
  ip: string | null;
  userAgent: string | null;
  actorSub: string | null;
  /** Lowercase 64-char hex (HMAC-SHA256 computed by the source). */
  actorKey: string | null;
  actorRole: string | null;
  /** `actor.name`: system account name (e.g. SSH user), never an e-mail. */
  actorName: string | null;
  target: string | null;
  attributes: Record<string, unknown>;
};

export type RejectedEvent = { index: number; id?: string; reason: RejectReason };
export type ParsedBatch = { events: NormalisedEvent[]; rejected: RejectedEvent[] };

export function isKnownKind(kind: string): boolean {
  return (EVENT_KINDS as readonly string[]).includes(kind) || CUSTOM_KIND_PATTERN.test(kind);
}

/**
 * Kinds only CyberWorks itself writes (its own source, through `storeEvents`, never through ingest): `panel.*` and
 * `custom.source.*` (e.g. `custom.source.dropped` from heartbeats). An external source sending one is rejected.
 */
export function isReservedKind(kind: string): boolean {
  return kind.startsWith("panel.") || kind.startsWith("custom.source.");
}

/** The ServerWorks namespace: only the source named {@link SERVERWORKS_SOURCE_NAME} may send these kinds. */
export const SERVERWORKS_KIND_PREFIX = "custom.serverworks.";
/** Name of the ServerWorks source (panel → Źródła; README „Rejestracja ServerWorks”). */
export const SERVERWORKS_SOURCE_NAME = "serverworks";

/**
 * Kinds a given source may not send: `custom.serverworks.*` from anything but the ServerWorks source – its events
 * raise alerts at their own severity (rule `serverworks-reported`), so no other source may speak for it.
 */
export function isReservedForSource(kind: string, sourceName: string | undefined): boolean {
  return kind.startsWith(SERVERWORKS_KIND_PREFIX) && sourceName !== SERVERWORKS_SOURCE_NAME;
}

// ---------------------------------------------------------------------------------------------------------------

/** Strings Postgres can store in `text`/`jsonb`: no NUL, no unpaired surrogates. */
function isStorableString(value: string): boolean {
  return !UNSTORABLE_CHARS.test(value);
}
/** NUL, or a surrogate half without its pair (`String#isWellFormed` is ES2024, beyond our `lib`). */
const UNSTORABLE_CHARS = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine(isStorableString)
    .nullish()
    .transform((v) => v ?? null);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const uuidSchema = z.uuid();

const eventSchema = z.strictObject({
  id: uuidSchema,
  occurredAt: z.string().max(64),
  kind: z.string().max(128),
  severity: z.enum(SEVERITIES).nullish(),
  ip: z.string().max(256).nullish(),
  userAgent: text(1024),
  actor: z
    .strictObject({
      sub: text(256),
      key: z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/)
        .nullish()
        .transform((v) => v?.toLowerCase() ?? null),
      role: text(64),
      name: text(256),
    })
    .nullish(),
  target: text(2048),
  attributes: z.custom<Record<string, unknown>>(isPlainObject).nullish(),
});

const batchSchema = z.strictObject({
  events: z.array(z.unknown()).min(1).max(BATCH_MAX_EVENTS),
});

const utcTimestamp = z.iso.datetime();

const count = z.int().min(0);

/** Largest value of a Postgres `integer` (int4): the traffic tables' counters. */
export const INT4_MAX = 2_147_483_647;
/** `http.summary` counters land in int4 columns, so larger values are `invalid_entry` (not a failed batch). */
const int4Count = z.int().min(0).max(INT4_MAX);

/** `http.summary`: one source's traffic for one UTC minute. Strict: no extra keys anywhere. */
export const httpSummarySchema = z.strictObject({
  /** Start of the minute, ISO 8601 UTC. */
  minute: utcTimestamp,
  status: z.strictObject({ "2xx": int4Count, "3xx": int4Count, "4xx": int4Count, "5xx": int4Count }),
  counts: z.strictObject({ "401": int4Count, "403": int4Count, "404": int4Count, "429": int4Count }),
  /** Whole milliseconds (round before sending). */
  avgMs: int4Count,
  maxMs: int4Count,
  topIps: z
    .array(z.strictObject({ ip: z.string().max(256), requests: int4Count, errors4xx: int4Count }))
    .max(HTTP_SUMMARY_MAX_TOP_IPS),
});
export type HttpSummaryAttributes = z.infer<typeof httpSummarySchema>;

const dataExportSchema = z.looseObject({ records: count });

const crowdsecDecisionSchema = z.looseObject({
  scenario: z.string().min(1).max(256),
  duration: z.union([z.string().min(1).max(64), count]),
  origin: z.string().min(1).max(32),
});

type Check<T> = { ok: true; value: T } | { ok: false; reason: RejectReason };
const fail = (reason: RejectReason): { ok: false; reason: RejectReason } => ({ ok: false, reason });

/**
 * Walks attributes iteratively (no recursion limit). Forbidden keys win over other defects so a leaked secret
 * is always reported as such; non-JSON values or unstorable strings are `invalid_entry`.
 */
function scanAttributes(attributes: Record<string, unknown>): RejectReason | null {
  let invalid = false;
  const stack: unknown[] = [attributes];
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) invalid = true;
    } else if (typeof value === "string") {
      if (!isStorableString(value)) invalid = true;
    } else if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        if (isForbiddenAttributeKey(key)) return "forbidden_attribute";
        if (!isStorableString(key)) invalid = true;
        stack.push(value[key]);
      }
    } else {
      invalid = true;
    }
  }
  return invalid ? "invalid_entry" : null;
}

function attributesByteLength(attributes: Record<string, unknown>): number {
  let json: string;
  try {
    json = JSON.stringify(attributes);
  } catch {
    return Number.POSITIVE_INFINITY; // e.g. nesting too deep to serialise
  }
  // UTF-8 bytes ≥ UTF-16 code units, so long strings fail without encoding them.
  if (json.length > ATTRIBUTES_MAX_BYTES) return json.length;
  return new TextEncoder().encode(json).length;
}

function checkKindAttributes(kind: string, attributes: Record<string, unknown>): Check<Record<string, unknown>> {
  switch (kind) {
    case "http.summary": {
      const parsed = httpSummarySchema.safeParse(attributes);
      if (!parsed.success) return fail("invalid_entry");
      const topIps: HttpSummaryAttributes["topIps"] = [];
      for (const entry of parsed.data.topIps) {
        const ip = normaliseIp(entry.ip);
        if (ip === null) return fail("invalid_entry");
        topIps.push({ ...entry, ip });
      }
      return { ok: true, value: { ...parsed.data, topIps } };
    }
    case "data.export":
      return dataExportSchema.safeParse(attributes).success ? { ok: true, value: attributes } : fail("invalid_entry");
    case "crowdsec.decision":
      return crowdsecDecisionSchema.safeParse(attributes).success
        ? { ok: true, value: attributes }
        : fail("invalid_entry");
    default:
      return { ok: true, value: attributes };
  }
}

function parseEvent(raw: unknown, now: Date, sourceName: string | undefined): Check<NormalisedEvent> {
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid_entry");
  const e = parsed.data;

  if (!isKnownKind(e.kind)) return fail("unknown_kind");
  if (isReservedKind(e.kind) || isReservedForSource(e.kind, sourceName)) return fail("reserved_kind");

  if (!utcTimestamp.safeParse(e.occurredAt).success) return fail("invalid_time");
  const occurredAt = new Date(e.occurredAt);
  const t = occurredAt.getTime();
  if (!Number.isFinite(t) || t < now.getTime() - MAX_EVENT_AGE_MS || t > now.getTime() + MAX_EVENT_FUTURE_MS) {
    return fail("invalid_time");
  }

  let ip: string | null = null;
  if (e.ip != null) {
    ip = normaliseIp(e.ip);
    if (ip === null) return fail("invalid_ip");
  }

  const rawAttributes = e.attributes ?? {};
  const scan = scanAttributes(rawAttributes);
  if (scan) return fail(scan);
  if (attributesByteLength(rawAttributes) > ATTRIBUTES_MAX_BYTES) return fail("attributes_too_large");
  const attributes = checkKindAttributes(e.kind, rawAttributes);
  if (!attributes.ok) return attributes;

  return {
    ok: true,
    value: {
      id: e.id.toLowerCase(),
      occurredAt,
      kind: e.kind,
      severity: e.severity ?? "info",
      ip,
      userAgent: e.userAgent,
      actorSub: e.actor?.sub ?? null,
      actorKey: e.actor?.key ?? null,
      actorRole: e.actor?.role ?? null,
      actorName: e.actor?.name ?? null,
      target: e.target,
      attributes: attributes.value,
    },
  };
}

function rejectedId(raw: unknown): string | undefined {
  if (!isPlainObject(raw) || typeof raw.id !== "string") return undefined;
  return uuidSchema.safeParse(raw.id).success ? raw.id.toLowerCase() : undefined;
}

/**
 * Validates and normalises an ingest request body. Pure; never throws. `now` anchors the time window; `sourceName` is
 * the authenticated source's name (decides {@link isReservedForSource}).
 */
export function parseBatch(body: unknown, now: Date, sourceName?: string): ParsedBatch | { error: "invalid_batch" } {
  const batch = batchSchema.safeParse(body);
  if (!batch.success) return { error: "invalid_batch" };

  const events: NormalisedEvent[] = [];
  const rejected: RejectedEvent[] = [];
  batch.data.events.forEach((raw, index) => {
    let result: Check<NormalisedEvent>;
    try {
      result = parseEvent(raw, now, sourceName);
    } catch {
      result = fail("invalid_entry");
    }
    if (result.ok) {
      events.push(result.value);
    } else {
      const id = rejectedId(raw);
      rejected.push(id === undefined ? { index, reason: result.reason } : { index, id, reason: result.reason });
    }
  });
  return { events, rejected };
}
