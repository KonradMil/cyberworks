/**
 * Drizzle schema (`casing: "snake_case"`). All timestamps are `timestamptz` and hold UTC instants.
 * Enumerated values are Postgres enums (`source_kind`, `severity`, `alert_state`).
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const tstz = () => timestamp({ withTimezone: true, mode: "date" });

export const sourceKind = pgEnum("source_kind", ["app", "server"]);
export const severity = pgEnum("severity", ["info", "notice", "warning", "critical"]);
export const alertState = pgEnum("alert_state", ["open", "acknowledged", "closed"]);

export type SourceKind = (typeof sourceKind.enumValues)[number];
export type Severity = (typeof severity.enumValues)[number];
export type AlertState = (typeof alertState.enumValues)[number];

/** Panel operators: mikroapps `sub` values allowed into the panel (besides the organization check). */
export const operators = pgTable("operators", {
  subject: text().primaryKey(),
  name: text().notNull(),
  addedAt: tstz().notNull().defaultNow(),
  addedBy: text(),
});

/** Apps and servers that send events. */
export const sources = pgTable("sources", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull().unique(),
  kind: sourceKind().notNull(),
  environment: text().notNull(),
  expectedIntervalSeconds: integer().notNull().default(60),
  /** Null = the default trap-path list. */
  trapPaths: text().array(),
  lastSeenAt: tstz(),
  agentVersion: text(),
  droppedTotal: bigint({ mode: "number" }).notNull().default(0),
  createdAt: tstz().notNull().defaultNow(),
  disabledAt: tstz(),
});

/** Ingest keys. Only the SHA-256 hex of the key is stored; `prefix` (first 8 chars) is for display. */
export const sourceKeys = pgTable(
  "source_keys",
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    keyHash: text().notNull().unique(),
    prefix: text().notNull(),
    createdAt: tstz().notNull().defaultNow(),
    expiresAt: tstz(),
    revokedAt: tstz(),
  },
  (t) => [index("source_keys_source_id_idx").on(t.sourceId)],
);

/** Security events. `id` is chosen by the source, so (sourceId, id) makes retried batches idempotent. */
export const events = pgTable(
  "events",
  {
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    id: uuid().notNull(),
    occurredAt: tstz().notNull(),
    receivedAt: tstz().notNull().defaultNow(),
    kind: text().notNull(),
    severity: severity().notNull(),
    ip: inet(),
    country: char({ length: 2 }),
    asn: integer(),
    userAgent: text(),
    actorSub: text(),
    actorKey: text(),
    /** System account name (e.g. an SSH user); never an e-mail. */
    actorName: text(),
    actorRole: text(),
    target: text(),
    attributes: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.id] }),
    index("events_kind_occurred_at_idx").on(t.kind, t.occurredAt),
    index("events_ip_occurred_at_idx").on(t.ip, t.occurredAt),
    index("events_actor_sub_occurred_at_idx").on(t.actorSub, t.occurredAt),
    index("events_actor_key_occurred_at_idx").on(t.actorKey, t.occurredAt),
    index("events_source_id_occurred_at_idx").on(t.sourceId, t.occurredAt),
    // Retention deletes by age and the unfiltered newest-first list.
    index("events_occurred_at_idx").on(t.occurredAt),
    // Rule windows select by arrival time (ruling R9: buffered events must still be evaluated).
    index("events_received_at_idx").on(t.receivedAt),
  ],
);

/** Per-minute traffic counts without IPs (13-month retention). `minute` is truncated UTC. */
export const trafficMinutes = pgTable(
  "traffic_minutes",
  {
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    minute: tstz().notNull(),
    status2xx: integer().notNull().default(0),
    status3xx: integer().notNull().default(0),
    status4xx: integer().notNull().default(0),
    status5xx: integer().notNull().default(0),
    count401: integer().notNull().default(0),
    count403: integer().notNull().default(0),
    count404: integer().notNull().default(0),
    count429: integer().notNull().default(0),
    avgMs: integer().notNull().default(0),
    maxMs: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.minute] }),
    // Retention deletes by minute alone (the PK leads with source_id).
    index("traffic_minutes_minute_idx").on(t.minute),
  ],
);

/** Top client IPs per source and minute (90-day retention, carries IPs). */
export const trafficTopIps = pgTable(
  "traffic_top_ips",
  {
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    minute: tstz().notNull(),
    ip: inet().notNull(),
    requests: integer().notNull().default(0),
    errors4xx: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.minute, t.ip] }),
    // Retention deletes by minute alone (the PK leads with source_id).
    index("traffic_top_ips_minute_idx").on(t.minute),
  ],
);

/** Grouped alerts: at most one non-closed alert per (ruleId, groupKey). */
export const alerts = pgTable(
  "alerts",
  {
    id: uuid().primaryKey().defaultRandom(),
    ruleId: text().notNull(),
    groupKey: text().notNull(),
    severity: severity().notNull(),
    state: alertState().notNull().default("open"),
    title: text().notNull(),
    reason: text().notNull(),
    firstSeenAt: tstz().notNull(),
    lastSeenAt: tstz().notNull(),
    eventCount: integer().notNull().default(0),
    sourceIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    acknowledgedBy: text(),
    closedBy: text(),
    /** When the alert was closed (null while open/acknowledged). Findings after a close are deduplicated against it. */
    closedAt: tstz(),
    note: text(),
    /** Set when the alert's events are reduced to a summary after 90 days. */
    summary: jsonb(),
    /** Highest severity a notification was already sent for (prevents repeat sends). */
    notifiedSeverity: text(),
    /**
     * Since when the alert has had a severity above `notifiedSeverity` (set on open and on a rise from a fully
     * notified severity). Health reports `notify: fail` when it stays unnotified for more than 15 minutes.
     */
    notifyPendingSince: tstz().notNull().defaultNow(),
  },
  (t) => [
    // Raw column name: the column is `state` in both casings.
    uniqueIndex("alerts_open_rule_group_uq")
      .on(t.ruleId, t.groupKey)
      .where(sql`state <> 'closed'`),
    index("alerts_state_last_seen_at_idx").on(t.state, t.lastSeenAt),
    // The newest closed alert of a (rule, key): findings after a close are checked against it.
    index("alerts_rule_group_closed_at_idx").on(t.ruleId, t.groupKey, t.closedAt),
  ],
);

/** Events linked to an alert (max 200 per alert, enforced by the application). No FK to events: they expire. */
export const alertEvents = pgTable(
  "alert_events",
  {
    alertId: uuid()
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    sourceId: uuid().notNull(),
    eventId: uuid().notNull(),
  },
  (t) => [primaryKey({ columns: [t.alertId, t.sourceId, t.eventId] })],
);

/**
 * Notification ledger (ruling R15): one row per (alert, severity, recipient, channel). A job claims a row before
 * sending (`sending`), so a concurrent job skips it; `sent` and `failed_permanent` are final – never sent again.
 * `failed_retryable` (or `sending` left behind by a crashed job for 10 min) may be claimed again.
 */
export const deliveryChannel = pgEnum("delivery_channel", ["email", "sms"]);
export const deliveryStatus = pgEnum("delivery_status", ["sending", "sent", "failed_permanent", "failed_retryable"]);
export type DeliveryChannel = (typeof deliveryChannel.enumValues)[number];
export type DeliveryStatus = (typeof deliveryStatus.enumValues)[number];

export const alertDeliveries = pgTable(
  "alert_deliveries",
  {
    alertId: uuid()
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    severity: severity().notNull(),
    /** No FK: a removed recipient keeps its history (and its final rows stay final). */
    recipientId: uuid().notNull(),
    channel: deliveryChannel().notNull(),
    status: deliveryStatus().notNull(),
    attempts: integer().notNull().default(0),
    /**
     * Short machine code of how the delivery ended, never a message text, address or number: the failure
     * (`smsworks_refused:budget_exceeded`, `smsapi:invalid_number`, `email:550`, …) or, for an SMS sent directly
     * after SmsWorks could not take it, why (`direct_after_smsworks_unavailable:no_scope`). Null = plain success.
     */
    reason: text(),
    /** SmsWorks message id of an SMS queued there (SMS_TRANSPORT=smsworks). */
    providerMessageId: text(),
    updatedAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.alertId, t.severity, t.recipientId, t.channel] })],
);

export const ruleSettings = pgTable("rule_settings", {
  ruleId: text().primaryKey(),
  enabled: boolean().notNull().default(true),
  params: jsonb().$type<Record<string, unknown>>().notNull().default({}),
});

export const mutes = pgTable(
  "mutes",
  {
    id: uuid().primaryKey().defaultRandom(),
    ruleId: text().notNull(),
    groupKey: text().notNull(),
    /** Null = muted until removed. */
    until: tstz(),
    reason: text().notNull(),
    createdBy: text().notNull(),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [index("mutes_rule_group_idx").on(t.ruleId, t.groupKey)],
);

export const recipients = pgTable("recipients", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  email: text(),
  /** E.164, e.g. +48600100200. */
  phone: text(),
  smsCritical: boolean().notNull().default(false),
  emailAll: boolean().notNull().default(false),
  digest: boolean().notNull().default(false),
});

/** Key/value settings (keys: `tunnelIps`, `allowedIps`). */
export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
});

export const ruleRuns = pgTable("rule_runs", {
  id: serial().primaryKey(),
  startedAt: tstz().notNull().defaultNow(),
  finishedAt: tstz(),
  /**
   * True only when the window loaded and every rule was attempted (single rules may still have failed – see
   * `failedRules`). Health counts only succeeded runs.
   */
  succeeded: boolean().notNull().default(false),
  /** Ids of the rules that threw (or whose findings could not be applied) in this run. */
  failedRules: text().array().notNull().default(sql`'{}'::text[]`),
  /** `<ruleId>: <message>` lines, capped at 4 KiB. */
  error: text(),
});

/**
 * Operator sessions (src/server/auth/service.ts). Only the SHA-256 of the cookie token is stored; `tokens` holds the
 * portal refresh + ID token, AES-256-GCM encrypted. Removing an operator ends their sessions (cascade).
 */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid().primaryKey().defaultRandom(),
    tokenHash: text().notNull().unique(),
    subject: text()
      .notNull()
      .references(() => operators.subject, { onDelete: "cascade" }),
    /** Portal session id (OIDC `sid`) – back-channel logout ends every session with it. */
    sid: text().notNull(),
    organizationId: text().notNull(),
    tokens: jsonb().$type<{ v: 1; iv: string; tag: string; data: string }>().notNull(),
    revalidateAt: tstz().notNull(),
    validatedAt: tstz().notNull(),
    refreshClaimedUntil: tstz(),
    expiresAt: tstz().notNull(),
    createdAt: tstz().notNull().defaultNow(),
    userAgent: text(),
    ip: text(),
  },
  (t) => [index("sessions_subject_sid_idx").on(t.subject, t.sid), index("sessions_expires_at_idx").on(t.expiresAt)],
);

/** Back-channel logout token ids already accepted (replay protection, kept ~10 minutes). */
export const usedLogoutTokens = pgTable("used_logout_tokens", {
  jti: text().primaryKey(),
  expiresAt: tstz().notNull(),
});
