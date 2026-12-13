/**
 * POST /api/auth/logout – ends the local session, then RP-initiated logout at the portal (`end_session_endpoint`
 * with the last ID token as `id_token_hint`); the portal asks "everywhere or only WatchWorks" and returns to
 * {APP_URL}/. Also used from the "no access" page (no local session – the ID token comes from its short cookie).
 * POST only + same-origin check: a cross-site page cannot log the user out.
 */
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { appUrl, cookieBase, redirectTo } from "@/server/auth/http";
import { getOidcClient } from "@/server/auth/oidc";
import { deleteSessionByToken } from "@/server/auth/service";
import { SESSION_COOKIE } from "@/server/auth/session";
import { DENIED_COOKIE, unsealDenied } from "@/server/auth/sign-in";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && origin !== appUrl("/").origin) return new Response("Forbidden", { status: 403 });

  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  const ended = token ? await deleteSessionByToken(token) : null;
  const idToken = ended?.idToken ?? unsealDenied(jar.get(DENIED_COOKIE)?.value)?.idToken ?? undefined;

  let location: URL;
  try {
    location = await getOidcClient().endSessionUrl(idToken);
  } catch (err) {
    console.warn(`[auth] logout: portal unavailable (${(err as Error).message}) – local session ended only`);
    location = appUrl("/?wylogowano=1");
  }
  const res = redirectTo(location);
  res.cookies.set(SESSION_COOKIE, "", { ...cookieBase, path: "/", maxAge: 0 });
  res.cookies.set(DENIED_COOKIE, "", { ...cookieBase, path: "/", maxAge: 0 });
  return res;
}
