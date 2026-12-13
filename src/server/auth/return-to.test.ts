import { describe, expect, it } from "vitest";
import { DEFAULT_RETURN_TO, safeReturnTo } from "./return-to";

describe("safeReturnTo", () => {
  it.each([
    ["/panel", "/panel"],
    ["/panel/rezerwacje?status=pending#top", "/panel/rezerwacje?status=pending#top"],
    ["/panel/../panel/uslugi", "/panel/uslugi"],
    ["/panel/klienci?q=%2F%2Fevil.com", "/panel/klienci?q=%2F%2Fevil.com"],
  ])("keeps the local path %s", (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });

  it.each([
    "https://evil.example/",
    "http://evil.example",
    "//evil.example/path",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "javascript:alert(1)",
    "data:text/html,x",
    "evil.example",
    "panel",
    "",
    "/api/auth/login",
    "/api/auth/logout",
    "/API/../api/auth/callback",
    "/%2e%2e/api/auth/login",
    "/" + "a".repeat(3000),
  ])("refuses %j", (input) => {
    expect(safeReturnTo(input)).toBe(DEFAULT_RETURN_TO);
  });

  it("refuses non-strings", () => {
    expect(safeReturnTo(undefined)).toBe(DEFAULT_RETURN_TO);
    expect(safeReturnTo(null)).toBe(DEFAULT_RETURN_TO);
    expect(safeReturnTo(["/panel"])).toBe(DEFAULT_RETURN_TO);
  });

  it("an encoded double slash stays a path on this origin", () => {
    const out = safeReturnTo("/%2F%2Fevil.example");
    expect(new URL(out, "https://kanbanworks.test").origin).toBe("https://kanbanworks.test");
  });
});
