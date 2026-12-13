/**
 * GET /api/auth/callback – the portal's redirect after sign-in. Validation, operator check and the sign-in events in
 * `src/server/auth/sign-in.ts`; here only cookies and redirects. A successful sign-in REPLACES the browser's previous
 * local session; a denied one ends it and shows „Brak dostępu”.
 */
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { authConfigFromEnv } from "@/server/auth/config";
import { appUrl, cookieBase, redirectTo } from "@/server/auth/http";
import { getOidcClient } from "@/server/auth/oidc";
import { deleteSessionByToken, validateSessionToken } from "@/server/auth/service";
import { SESSION_COOKIE, sessionCookieOptions } from "@/server/auth/session";
import { completeSignIn, DENIED_COOKIE, DENIED_TTL_S, loginCookieName, sealDenied } from "@/server/auth/sign-in";
import { requestMetaFromHeaders } from "@/server/security/request-meta";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const jar = await cookies();
  const previous = jar.get(SESSION_COOKIE)?.value;
  // Rebuild the registered redirect URI (never the Host header) so the library compares exactly that.
  const callbackUrl = new URL(authConfigFromEnv().redirectUri);
  callbackUrl.search = req.nextUrl.search;
  // The pre-login cookie of THIS sign-in (one per tab), found by the returned state.
  const state = req.nextUrl.searchParams.get("state");
  const loginCookie = state && state.length <= 200 ? loginCookieName(state) : null;

  const outcome = await completeSignIn(getOidcClient(), {
    callbackUrl,
    loginCookie: loginCookie ? jar.get(loginCookie)?.value : undefined,
    ...requestMetaFromHeaders(req.headers),
  });

  let res;
  if (outcome.kind === "signed_in") {
    if (previous) await deleteSessionByToken(previous);
    res = redirectTo(appUrl(outcome.returnTo));
    res.cookies.set(SESSION_COOKIE, outcome.token, sessionCookieOptions(outcome.expiresAt));
    res.cookies.set(DENIED_COOKIE, "", { ...cookieBase, path: "/", maxAge: 0 });
  } else if (outcome.kind === "denied") {
    if (previous) await deleteSessionByToken(previous);
    res = redirectTo(appUrl("/brak-dostepu"));
    res.cookies.set(SESSION_COOKIE, "", { ...cookieBase, path: "/", maxAge: 0 });
    res.cookies.set(DENIED_COOKIE, sealDenied(outcome.denied), { ...cookieBase, path: "/", maxAge: DENIED_TTL_S });
  } else if (outcome.code === "cancelled" && previous && (await validateSessionToken(previous))) {
    // Cancelled at the picker: the current session is still fine.
    res = redirectTo(appUrl("/"));
  } else {
    res = redirectTo(appUrl(`/logowanie/blad?kod=${outcome.code}`));
  }
  if (loginCookie) res.cookies.set(loginCookie, "", { ...cookieBase, path: "/api/auth", maxAge: 0 });
  return res;
}
