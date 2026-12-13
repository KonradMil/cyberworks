/**
 * Next.js session helpers for Server Components, Server Actions and Route Handlers.
 *
 *   const s = await requireOperator();   // every panel page and server action; redirects to sign-in when needed
 *   const s = await getSession();        // SessionContext | null, no redirect
 *
 * `SessionContext` = { sessionId, expiresAt, sid, organizationId, operator: { subject, name } }. One role: a valid
 * session IS an operator (operators.ts decides at sign-in and at every re-validation with the portal).
 */
import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeReturnTo } from "./return-to";
import { type SessionContext, validateSessionToken } from "./service";

export type { SessionContext } from "./service";

export const SESSION_COOKIE = "ww_session";

/** Request header set by `src/proxy.ts` with the requested path (+ query) – the `returnTo` of a sign-in. */
export const REQUEST_PATH_HEADER = "x-ww-request-path";

/** `state` the portal hands back after RP-initiated logout (oidc.ts `endSessionUrl`). */
export const SIGNED_OUT_STATE = "wylogowano";

/** Per-request memoised session lookup. */
export const getSession = cache(async (): Promise<SessionContext | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return validateSessionToken(token);
});

/** URL that starts a sign-in through mikroapps and comes back to `returnTo`. */
export function signInUrl(returnTo?: string): string {
  const target = safeReturnTo(returnTo);
  return `/api/auth/login?returnTo=${encodeURIComponent(target)}`;
}

/**
 * Where an unauthenticated request for `path` goes: right after a logout (the portal returns to `/?state=wylogowano`)
 * to the "signed out" page – an immediate new sign-in would silently re-enter while the portal session lives on;
 * otherwise into the sign-in flow, back to `path` afterwards.
 */
export function unauthenticatedRedirect(path: string | null | undefined): string {
  const url = URL.parse(path ?? "/", "http://watchworks.invalid");
  if (url && url.pathname === "/" && (url.searchParams.get("state") === SIGNED_OUT_STATE || url.searchParams.has(SIGNED_OUT_STATE))) {
    return "/wylogowano";
  }
  return signInUrl(path ?? undefined);
}

/** The signed-in operator, or a redirect into the sign-in flow (back to the requested page afterwards). */
export async function requireOperator(): Promise<SessionContext> {
  const session = await getSession();
  if (!session) redirect(unauthenticatedRedirect((await headers()).get(REQUEST_PATH_HEADER)));
  return session;
}

export function sessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    sameSite: (process.env.NODE_ENV === "production" ? "none" : "lax") as "none" | "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  };
}
