/**
 * Cookie attributes of the sign-in flow. `SameSite=Lax` everywhere: the OIDC callback is a top-level GET, so Lax
 * carries the pre-login cookie, and the panel is never framed (next.config: frame-ancestors 'none'), so no cookie
 * needs to travel on cross-site requests. `Secure` in production.
 */
export function cookieBaseFor(nodeEnv: string | undefined = process.env.NODE_ENV) {
  return { httpOnly: true, sameSite: "lax" as const, secure: nodeEnv === "production" };
}

export const cookieBase = cookieBaseFor();

/** The `ww_session` cookie: the base attributes, site-wide, until the session's expiry. */
export function sessionCookieOptions(expiresAt: Date, nodeEnv: string | undefined = process.env.NODE_ENV) {
  return { ...cookieBaseFor(nodeEnv), path: "/", expires: expiresAt };
}
