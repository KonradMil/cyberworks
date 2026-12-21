/**
 * `Idempotency-Key` of platform actions (contract §3.5).
 *
 * - Scope: (company = tenant, `client_id`, `sub`, action) – one AI client id is shared by many people, and a stored
 *   response is never replayed to someone else. Records live 24 hours; older ones are ignored, deleted on lookup and
 *   swept by `deleteExpired` (run it from the app's daily cleanup job).
 * - The record is written in the SAME transaction as the change, so a stored 200 always means the change committed.
 * - In progress: the request transaction holds a transaction-scoped advisory lock on the key; a second request that
 *   cannot take it at once answers `409 idempotency_in_progress` instead of waiting.
 * - Same body = equal canonical JSON (object key order and whitespace do not matter); a body that is not JSON is
 *   compared byte for byte (`json:` / `raw:` prefixes keep the two from colliding).
 *
 * Storage goes through `IdempotencyStore`; `drizzleIdempotencyStore` implements it over the app's own table.
 */
import { createHash } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { column, lockKey, rowsOf, tryAdvisoryXactLock, type AnyPgDatabase, type IdempotencyTableSpec } from "../db";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const REPLAY_HEADER = "Idempotent-Replay";

export interface IdempotencyScope {
  tenantId: string;
  clientId: string;
  /** Token `sub`. */
  subject: string;
  action: string;
  key: string;
}

export interface StoredResponse {
  status: number;
  body: unknown;
}

export interface StoredRecord extends StoredResponse {
  requestHash: string;
}

/** Outcomes that are not stored (§3.5): the client may simply retry them. */
export function isStorable(status: number): boolean {
  return !(status === 401 || status === 403 || status === 429 || status >= 500);
}

export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** Hash of a request body: canonical JSON when it parses, else the raw text. */
export function requestHash(raw: string, parsed: { ok: true; value: unknown } | { ok: false }): string {
  const material = parsed.ok ? `json:${JSON.stringify(canonical(parsed.value))}` : `raw:${raw}`;
  return createHash("sha256").update(material).digest("hex");
}

/** The advisory-lock name of one key (unambiguous: JSON-encoded parts). */
export const idempotencyLockKey = (s: IdempotencyScope) => lockKey("platform-action", s.tenantId, s.clientId, s.subject, s.action, s.key);

export interface IdempotencyStore<Tx> {
  /** Takes the key's lock for the rest of the transaction; false = another request with the key is running. */
  tryLock(tx: Tx, scope: IdempotencyScope): Promise<boolean>;
  /** The live record of the key (an expired one is deleted and reported as none). */
  find(tx: Tx, scope: IdempotencyScope, now: Date): Promise<StoredRecord | null>;
  store(tx: Tx, scope: IdempotencyScope, hash: string, outcome: StoredResponse, now: Date): Promise<void>;
  /** Maintenance: deletes records older than the TTL across all tenants; returns how many. */
  deleteExpired(db: Tx, now: Date): Promise<number>;
}

/** `IdempotencyStore` over the app's drizzle table (any column naming – see `IdempotencyTableSpec`). */
export function drizzleIdempotencyStore(spec: IdempotencyTableSpec, ttlMs = IDEMPOTENCY_TTL_MS): IdempotencyStore<AnyPgDatabase> {
  const t = spec.table;
  const c = spec.columns;
  const col = (k: string) => column(t, k);
  const where = (s: IdempotencyScope) =>
    and(eq(col(c.tenant), s.tenantId), eq(col(c.clientId), s.clientId), eq(col(c.subject), s.subject), eq(col(c.action), s.action), eq(col(c.key), s.key))!;
  const expiredBefore = (now: Date) =>
    c.expiresAt ? sql`${col(c.expiresAt)} <= ${now.toISOString()}::timestamptz` : sql`${col(c.createdAt)} <= ${new Date(now.getTime() - ttlMs).toISOString()}::timestamptz`;

  return {
    tryLock: (tx, s) => tryAdvisoryXactLock(tx, idempotencyLockKey(s)),

    async find(tx, s, now) {
      const rows = rowsOf<{ hash: string; status: number; body: unknown; expired: boolean }>(
        await tx.execute(
          sql`select ${col(c.requestHash)} as hash, ${col(c.status)} as status, ${col(c.body)} as body, (${expiredBefore(now)}) as expired
              from ${t} where ${where(s)} limit 1`,
        ),
      );
      const row = rows[0];
      if (!row) return null;
      if (row.expired) {
        await tx.delete(t).where(where(s));
        return null;
      }
      const body = typeof row.body === "string" ? (JSON.parse(row.body) as unknown) : row.body;
      return { requestHash: row.hash, status: Number(row.status), body };
    },

    async store(tx, s, hash, outcome, now) {
      await tx.insert(t).values({
        [c.tenant]: s.tenantId,
        [c.clientId]: s.clientId,
        [c.subject]: s.subject,
        [c.action]: s.action,
        [c.key]: s.key,
        [c.requestHash]: hash,
        [c.status]: outcome.status,
        [c.body]: outcome.body,
        [c.createdAt]: now,
        ...(c.expiresAt ? { [c.expiresAt]: new Date(now.getTime() + ttlMs) } : {}),
      } as never);
    },

    async deleteExpired(db, now) {
      const cond = c.expiresAt ? lt(col(c.expiresAt), now) : lt(col(c.createdAt), new Date(now.getTime() - ttlMs));
      const res = await db.delete(t).where(cond).returning({ k: col(c.key) });
      return res.length;
    },
  };
}
