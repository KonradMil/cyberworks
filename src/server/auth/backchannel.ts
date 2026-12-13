/**
 * OIDC Back-Channel Logout 1.0 receiver (integration guide §7): validate the logout token (oidc.ts), end every local
 * session of that portal session (`sid` + `sub`). 200 also when nothing matched, 400 for invalid tokens; never a
 * redirect. A replayed `jti` is answered `200` and does nothing more (the logout it asked for already happened).
 */
import { lte } from "drizzle-orm";
import { db } from "@/db/client";
import { usedLogoutTokens } from "@/db/schema";
import type { OidcClient } from "./oidc";
import { endSessionsForPortalSession } from "./service";

/** How long a seen `jti` is remembered: longer than the accepted token age (5 min) plus clock skew. */
export const JTI_RETENTION_MS = 10 * 60 * 1000;

export type BackchannelResult = { status: 200; ended: number; replayed?: true } | { status: 400; error: string };

export async function handleBackchannelLogout(
  oidc: OidcClient,
  logoutToken: string | null,
  deps: { now?: () => Date } = {},
): Promise<BackchannelResult> {
  const now = deps.now?.() ?? new Date();
  if (!logoutToken) return { status: 400, error: "missing logout_token" };

  let claims;
  try {
    claims = await oidc.verifyLogoutToken(logoutToken);
  } catch (err) {
    return { status: 400, error: (err as Error).message };
  }

  // Replay protection: first writer wins (unique primary key), across all app instances.
  const expiresAt = new Date(Math.max(now.getTime() + JTI_RETENTION_MS, claims.exp * 1000));
  const [fresh] = await db
    .insert(usedLogoutTokens)
    .values({ jti: claims.jti, expiresAt })
    .onConflictDoNothing()
    .returning({ jti: usedLogoutTokens.jti });
  if (!fresh) return { status: 200, ended: 0, replayed: true };

  const ended = await endSessionsForPortalSession(claims.sub, claims.sid);
  await db.delete(usedLogoutTokens).where(lte(usedLogoutTokens.expiresAt, now));
  return { status: 200, ended };
}
