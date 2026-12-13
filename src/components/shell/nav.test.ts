import { describe, expect, it } from "vitest";
import { activeNavKey } from "./nav";

describe("shell navigation", () => {
  it("lights the entry of the current screen", () => {
    expect(activeNavKey("/")).toBe("overview");
    expect(activeNavKey("/alarmy")).toBe("alerts");
    expect(activeNavKey("/alarmy/0b7c5d0e-9a40-4a39-9d39-0c1a2b3c4d5e")).toBe("alerts");
    expect(activeNavKey("/zrodla/x")).toBe("sources");
    expect(activeNavKey("/ustawienia")).toBe("settings");
  });

  it("lights nothing for unknown paths or look-alike prefixes", () => {
    expect(activeNavKey("/nieznane")).toBeNull();
    expect(activeNavKey("/alarmyx")).toBeNull();
  });
});
