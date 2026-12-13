/**
 * Local operator sessions (framework-agnostic; Next.js glue in `./session.ts`).
 *
 * A session is created at the OIDC callback: opaque random token in the `cw_session` cookie, only its SHA-256 in
 * `sessions.token_hash`, plus the portal `sid`, the organization of this sign-in and the portal refresh + ID token
 * (AES-256-GCM encrypted). Lifetime and re-validation (see `SESSION_POLICY`):
 * - every request validates the local row: it must not be expired, its operator must still exist (removing an
 *   operator deletes the sessions too) and its organization must still be `CYBERWORKS_ORGANIZATION_ID`;
 * - once the portal access token has expired (`revalidate_at`, ≈ 10 min of activity) the session is re-validated with
 *   a refresh (single-flight per session – refresh tokens rotate); the fresh ID token must be the same person in the
 *   same company and still pass `resolveOperatorAccess`;
 * - `invalid_grant` (logged out of the portal, removed from the company, app disabled, …) ends the session at once;
 * - portal unreachable: the session keeps working for `outageGraceMs` after its last successful validation;
 * - sliding expiry = the refresh token's window (14 days), never more than 30 days after sign-in;
 * - a back-channel logout from the portal ends every session with that `sid` immediately.
 */
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { db } from "@/db/client";
import { operators, sessions, usedLogoutTokens } from "@/db/schema";
import { identityFromClaims } from "./claims";
import { operatorAccessConfigFromEnv } from "./config";
import { getOidcClient, isInvalidGrant, isPortalUnavailable, type OidcClient, type TokenResult } from "./oidc";
import { resolveOperatorAccess } from "./operators";
import { decryptSessionTokens, encryptSessionTokens, hashToken, newSessionToken, type SessionTokens } from "./tokens";

export { hashToken } from "./tokens";

export const SESSION_POLICY = {
  /** Never longer than the portal's absolute session / refresh-token lifetime. */
  absoluteMs: 30 * 24 * 60 * 60 * 1000,
  /** Sliding window, same as the portal refresh token (each successful refresh extends it). */
  idleMs: 14 * 24 * 60 * 60 * 1000,
  /** Re-validation interval when the token response carries no `expires_in` (portal: 10 min). */
  defaultRevalidateMs: 10 * 60 * 1000,
  /** Portal outage tolerance: an open session keeps working this long after its last successful validation. */
  outageGraceMs: 4 * 60 * 60 * 1000,
  /** While the portal is unreachable, try again at most this often (other requests just use the session). */
  outageRetryMs: 60 * 1000,
  /** Single-flight refresh claim (longer than the 5 s HTTP timeout towards the portal). */
  refreshClaimMs: 30 * 1000,
} as const;

/** What `requireOperator()` returns – the signed-in operator. */
export interface SessionContext {
  sessionId: string;
  expiresAt: Date;
  /** Portal session id (OIDC `sid`). */
  sid: string;
  organizationId: string;
  operator: { subject: string; name: string };
}

export interface SessionDeps {
  /** Portal client for re-validation; default: the app's (from env). */
  oidc?: OidcClient;
  now?: () => Date;
}

function expiryFor(createdAt: Date, now: Date): Date {
  return new Date(Math.min(createdAt.getTime() + SESSION_POLICY.absoluteMs, now.getTime() + SESSION_POLICY.idleMs));
}

function revalidateAtFor(tokens: TokenResult, now: Date): Date {
  const s = typeof tokens.expires_in === "number" && tokens.expires_in > 0 ? tokens.expires_in * 1000 : SESSION_POLICY.defaultRevalidateMs;
  return new Date(now.getTime() + Math.min(s, SESSION_POLICY.defaultRevalidateMs * 6));
}

export interface NewSession {
  subject: string;
  organizationId: string;
  sid: string;
  tokens: TokenResult;
  userAgent?: string | null;
  ip?: string | null;
}

/** Creates a session and returns the raw token (for the cookie). Only the hash is stored. */
export async function createSession(input: NewSession, deps: SessionDeps = {}) {
  const now = deps.now?.() ?? new Date();
  if (!input.tokens.refresh_token || !input.tokens.id_token) throw new Error("token response without refresh_token / id_token");
  const token = newSessionToken();
  const expiresAt = expiryFor(now, now);
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    subject: input.subject,
    organizationId: input.organizationId,
    sid: input.sid,
    tokens: encryptSessionTokens({ refreshToken: input.tokens.refresh_token, idToken: input.tokens.id_token }),
    revalidateAt: revalidateAtFor(input.tokens, now),
    validatedAt: now,
    expiresAt,
    createdAt: now,
    userAgent: input.userAgent?.slice(0, 500) ?? null,
    ip: input.ip?.slice(0, 100) ?? null,
  });
  return { token, expiresAt };
}

async function loadSession(tokenHash: string, now: Date) {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      createdAt: sessions.createdAt,
      sid: sessions.sid,
      organizationId: sessions.organizationId,
      revalidateAt: sessions.revalidateAt,
      validatedAt: sessions.validatedAt,
      subject: operators.subject,
      name: operators.name,
    })
    .from(sessions)
    .innerJoin(operators, eq(operators.subject, sessions.subject))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);
  // The configured company may have changed since sign-in: such sessions no longer count.
  if (!row || row.organizationId !== operatorAccessConfigFromEnv().organizationId) return null;
  return row;
}

type LoadedSession = NonNullable<Awaited<ReturnType<typeof loadSession>>>;

function toContext(row: LoadedSession): SessionContext {
  return {
    sessionId: row.sessionId,
    expiresAt: row.expiresAt,
    sid: row.sid,
    organizationId: row.organizationId,
    operator: { subject: row.subject, name: row.name },
  };
}

/**
 * Resolves a raw cookie token to a session context, or null if invalid / expired / not an operator any more / refused
 * by the portal at re-validation.
 */
export async function validateSessionToken(token: string, deps: SessionDeps = {}): Promise<SessionContext | null> {
  if (!token) return null;
  const now = deps.now?.() ?? new Date();
  const tokenHash = hashToken(token);
  const row = await loadSession(tokenHash, now);
  if (!row) return null;
  if (row.revalidateAt > now) return toContext(row);

  const outcome = await revalidateSession(row, { ...deps, now: () => now });
  if (outcome === "ended") return null;
  if (outcome === "refreshed") {
    const fresh = await loadSession(tokenHash, now);
    return fresh ? toContext(fresh) : null;
  }
  // Not refreshed now (portal unreachable or another request is refreshing): valid within the outage grace window.
  return row.validatedAt.getTime() + SESSION_POLICY.outageGraceMs > now.getTime() ? toContext(row) : null;
}

export type RevalidationOutcome = "refreshed" | "ended" | "pending";

/**
 * Refreshes the session's tokens with the portal (single-flight). `ended`: the portal refused (or access is now
 * denied) – the session row is deleted. `pending`: nothing was decided (portal unreachable or another request holds
 * the claim).
 */
export async function revalidateSession(
  row: { sessionId: string; createdAt: Date; subject: string; organizationId: string },
  deps: SessionDeps = {},
): Promise<RevalidationOutcome> {
  const now = deps.now?.() ?? new Date();
  const [claimed] = await db
    .update(sessions)
    .set({ refreshClaimedUntil: new Date(now.getTime() + SESSION_POLICY.refreshClaimMs) })
    .where(
      and(
        eq(sessions.id, row.sessionId),
        lte(sessions.revalidateAt, now),
        or(isNull(sessions.refreshClaimedUntil), lte(sessions.refreshClaimedUntil, now)),
      ),
    )
    .returning({ tokens: sessions.tokens });
  if (!claimed) return "pending";

  const end = async () => {
    await db.delete(sessions).where(eq(sessions.id, row.sessionId));
    return "ended" as const;
  };

  let stored: SessionTokens;
  try {
    stored = decryptSessionTokens(claimed.tokens);
  } catch {
    return end();
  }

  let result: TokenResult;
  try {
    result = await (deps.oidc ?? getOidcClient()).refresh(stored.refreshToken);
  } catch (err) {
    if (!isInvalidGrant(err) && isPortalUnavailable(err)) {
      console.warn(`[auth] refresh: portal unavailable (${(err as Error).message}); session kept within grace window`);
      await db
        .update(sessions)
        .set({ refreshClaimedUntil: new Date(now.getTime() + SESSION_POLICY.outageRetryMs) })
        .where(eq(sessions.id, row.sessionId));
      return "pending";
    }
    console.info(`[auth] refresh refused (${isInvalidGrant(err) ? "invalid_grant" : (err as Error).message}); local session ended`);
    return end();
  }

  // The new ID token re-states who and where; it must be the same person and company as at sign-in, still admitted.
  if (result.id_token) {
    let identity;
    try {
      identity = identityFromClaims(result.claims() as Record<string, unknown> | undefined);
    } catch {
      return end();
    }
    if (identity.sub !== row.subject || identity.organization.id !== row.organizationId) return end();
    const access = await resolveOperatorAccess(identity);
    if (!access.ok) return end();
  }

  await db
    .update(sessions)
    .set({
      tokens: encryptSessionTokens({
        refreshToken: result.refresh_token ?? stored.refreshToken,
        idToken: result.id_token ?? stored.idToken,
      }),
      revalidateAt: revalidateAtFor(result, now),
      validatedAt: now,
      refreshClaimedUntil: null,
      expiresAt: expiryFor(row.createdAt, now),
    })
    .where(eq(sessions.id, row.sessionId));
  return "refreshed";
}

/** Deletes the session; returns its last ID token (for RP-initiated logout) when there was one. */
export async function deleteSessionByToken(token: string): Promise<{ idToken: string | null } | null> {
  const [row] = await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).returning({ tokens: sessions.tokens });
  if (!row) return null;
  try {
    return { idToken: decryptSessionTokens(row.tokens).idToken };
  } catch {
    return { idToken: null };
  }
}

/** Back-channel logout: ends every local session of portal session `sid` belonging to `sub`. */
export async function endSessionsForPortalSession(subject: string, sid: string): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(and(eq(sessions.sid, sid), eq(sessions.subject, subject)))
    .returning({ id: sessions.id });
  return deleted.length;
}

/** Housekeeping (retention job): expired local sessions and remembered logout-token ids. */
export async function deleteExpiredAuthData(now = new Date()) {
  const s = await db.delete(sessions).where(lte(sessions.expiresAt, now)).returning({ id: sessions.id });
  const j = await db.delete(usedLogoutTokens).where(lte(usedLogoutTokens.expiresAt, now)).returning({ jti: usedLogoutTokens.jti });
  return { sessions: s.length, logoutTokenIds: j.length };
}
