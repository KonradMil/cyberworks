/**
 * POST /api/auth/backchannel-logout – OIDC Back-Channel Logout from the portal (form-encoded `logout_token`).
 * 200 (also when no session matched, and for a replayed jti) / 400 for invalid tokens / 413 for a body over 16 KiB;
 * never a redirect, never cached.
 */
import { handleBackchannelLogout } from "@/server/auth/backchannel";
import { getOidcClient } from "@/server/auth/oidc";
import { readTextCapped } from "@/lib/read-capped";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
/** A logout token is a few hundred bytes; anything far larger is not one. */
const MAX_BODY_BYTES = 16_384;

export async function POST(req: Request) {
  let token: string | null = null;
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("application/x-www-form-urlencoded")) {
    const body = await readTextCapped(req, MAX_BODY_BYTES);
    if (body === null) return Response.json({ error: "invalid_request" }, { status: 413, headers: HEADERS });
    token = new URLSearchParams(body).get("logout_token");
  }
  const result = await handleBackchannelLogout(getOidcClient(), token);
  if (result.status === 200) {
    console.info(`[auth] back-channel logout: ended ${result.ended} session(s)${result.replayed ? " (replayed jti)" : ""}`);
    return new Response(null, { status: 200, headers: HEADERS });
  }
  console.warn(`[auth] back-channel logout rejected: ${result.error}`);
  return Response.json({ error: "invalid_request" }, { status: 400, headers: HEADERS });
}
