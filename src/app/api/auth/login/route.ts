/**
 * GET /api/auth/login – starts a sign-in through mikroapps (authorization code + PKCE, state, nonce).
 *
 *   ?returnTo=/alarmy          safe relative path to land on afterwards (default /)
 *   ?prompt=select_account     the portal always shows its account/company picker
 *
 * A signed-in operator without a prompt goes straight to `returnTo`.
 */
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { appUrl, cookieBase, redirectTo } from "@/server/auth/http";
import { getOidcClient } from "@/server/auth/oidc";
import { safeReturnTo } from "@/server/auth/return-to";
import { validateSessionToken } from "@/server/auth/service";
import { SESSION_COOKIE } from "@/server/auth/session";
import { LOGIN_STATE_TTL_S, loginCookiesToDrop, startSignIn } from "@/server/auth/sign-in";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const returnTo = safeReturnTo(params.get("returnTo"));
  const selectAccount = params.get("prompt") === "select_account";

  const jar = await cookies();
  if (!selectAccount) {
    const token = jar.get(SESSION_COOKIE)?.value;
    if (token && (await validateSessionToken(token))) return redirectTo(appUrl(returnTo));
  }

  let started;
  try {
    started = await startSignIn(getOidcClient(), { returnTo, selectAccount });
  } catch (err) {
    console.warn(`[auth] login: portal discovery failed (${(err as Error).message})`);
    return redirectTo(appUrl("/logowanie/blad?kod=unavailable"));
  }
  const res = redirectTo(started.url);
  // One cookie per sign-in (parallel tabs); keep at most a few.
  for (const name of loginCookiesToDrop(jar.getAll())) res.cookies.set(name, "", { ...cookieBase, path: "/api/auth", maxAge: 0 });
  res.cookies.set(started.cookieName, started.cookieValue, { ...cookieBase, path: "/api/auth", maxAge: LOGIN_STATE_TTL_S });
  return res;
}
