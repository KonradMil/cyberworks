import { describe, expect, it } from "vitest";
import { cookieBaseFor, sessionCookieOptions } from "./cookie-options";

describe("cookie options", () => {
  const expires = new Date("2026-12-27T12:00:00Z");

  it("session cookie: httpOnly, SameSite=Lax, site-wide, until expiry; Secure only in production", () => {
    expect(sessionCookieOptions(expires, "production")).toEqual({ httpOnly: true, sameSite: "lax", secure: true, path: "/", expires });
    expect(sessionCookieOptions(expires, "development")).toEqual({ httpOnly: true, sameSite: "lax", secure: false, path: "/", expires });
  });

  it("pre-login / denied cookies share the base: never SameSite=None", () => {
    expect(cookieBaseFor("production")).toEqual({ httpOnly: true, sameSite: "lax", secure: true });
    expect(cookieBaseFor("test").sameSite).toBe("lax");
  });
});
