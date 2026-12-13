import { describe, expect, it } from "vitest";
import { messages, moduleMessages, t } from "./index";
import { pl } from "./pl";

describe("i18n entry point", () => {
  it("exposes shared strings and every module under one typed object", () => {
    expect(t.app.name).toBe(pl.app.name);
    for (const [key, value] of Object.entries(moduleMessages)) {
      expect(messages[key as keyof typeof messages]).toBe(value);
      expect(Object.keys(pl)).not.toContain(key);
    }
  });
});
