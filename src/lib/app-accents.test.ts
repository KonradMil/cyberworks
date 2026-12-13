import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ACCENTS, APP_ON_ACCENT, appAccent } from "./app-accents";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("app accents (mikroapps world)", () => {
  it("every app colour keeps at least 4.5:1 under the ink drawn on it", () => {
    for (const [key, hex] of Object.entries(APP_ACCENTS)) {
      expect(contrast(hex, APP_ON_ACCENT), key).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("unknown apps get no colour", () => {
    expect(appAccent("example")).toBeNull();
    expect(appAccent("toString")).toBeNull();
    expect(appAccent("bookworks")).toBe("#FF8466");
  });

  it("the Noc tokens carry WatchWorks' signal colour and keep text readable on every surface", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    // The last declaration wins: the shared block first, then the app's own overrides (--signal, --glow).
    const token = (name: string) => {
      const all = [...css.matchAll(new RegExp(`^\\s*--${name}:\\s*(#[0-9a-fA-F]{6});`, "gm"))];
      if (all.length === 0) throw new Error(`--${name} not found`);
      return all.at(-1)![1]!.toUpperCase();
    };
    // WatchWorks is not in the portal's APP_ACCENTS yet: its own signal colour must not borrow another app's.
    expect(Object.values(APP_ACCENTS).map((c) => c.toUpperCase())).not.toContain(token("signal"));
    expect(contrast(token("signal"), token("on-signal"))).toBeGreaterThanOrEqual(4.5);
    for (const surface of ["bg", "surface", "surface-2", "surface-3"]) {
      for (const text of ["text", "text-2", "text-3", "signal", "ok", "warn", "err", "info-text"]) {
        expect(contrast(token(text), token(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
