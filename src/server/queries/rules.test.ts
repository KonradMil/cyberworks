import { describe, expect, it } from "vitest";
import { t } from "@/i18n";
import { getRule, RULES } from "@/server/rules/registry";
import { paramFields } from "./rules";

describe("paramFields", () => {
  it("describes numbers with their bounds and string lists from the zod schema", () => {
    const trap = getRule("trap-paths")!;
    expect(paramFields(trap, { threshold: 7, windowMinutes: 5 })).toEqual([
      { name: "threshold", type: "integer", min: 1, value: 7, defaultValue: 5 },
      { name: "windowMinutes", type: "integer", min: 1, max: 1440, value: 5, defaultValue: 5 },
    ]);
    const errors = paramFields(getRule("errors-5xx")!, getRule("errors-5xx")!.defaults as Record<string, unknown>);
    expect(errors[0]).toMatchObject({ name: "thresholdPercent", type: "number", min: 0, exclusiveMin: true, max: 100 });
    const country = paramFields(getRule("admin-new-country")!, { roles: ["owner"], lookbackDays: 90, windowMinutes: 10 });
    expect(country[0]).toEqual({ name: "roles", type: "strings", minItems: 1, value: ["owner"], defaultValue: ["owner", "admin"] });
  });

  it("covers every param of every rule and has a Polish label for each", () => {
    for (const def of RULES) {
      const fields = paramFields(def, def.defaults as Record<string, unknown>);
      expect(fields.map((f) => f.name).sort(), def.id).toEqual(Object.keys(def.defaults as object).sort());
      for (const f of fields) expect((t.rules.params as Record<string, string>)[f.name], `${def.id}.${f.name}`).toBeTruthy();
      expect(t.rules.defs[def.id as keyof typeof t.rules.defs]?.name, def.id).toBeTruthy();
    }
  });
});
