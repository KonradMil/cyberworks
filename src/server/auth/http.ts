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

export { cookieBase } from "./cookie-options";
