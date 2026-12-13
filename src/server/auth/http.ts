/** Small helpers shared by the auth route handlers (src/app/api/auth/*). */
import "server-only";
import { NextResponse } from "next/server";
import { authConfigFromEnv } from "./config";

/** Absolute URL on this app (APP_URL – never the Host header, which a proxy or a client controls). */
export function appUrl(path: string): URL {
  return new URL(path, `${authConfigFromEnv().appUrl}/`);
}

export function redirectTo(location: URL | string, status: 302 | 303 = 303): NextResponse {
  const res = NextResponse.redirect(location, status);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/**
 * Production uses `None` so a sign-in started inside the portal's miniapp dialog survives the cross-site callback.
 * `None` requires `Secure`, so local http stays `Lax`.
 */
export const cookieBase = {
  httpOnly: true,
  sameSite: (process.env.NODE_ENV === "production" ? "none" : "lax") as "none" | "lax",
  secure: process.env.NODE_ENV === "production",
};
