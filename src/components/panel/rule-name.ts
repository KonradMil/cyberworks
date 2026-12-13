import { t } from "@/i18n";
import { ENGINE_TRUNCATED_RULE_ID } from "@/server/alerts/service";

/** Polish display name of a rule id (falls back to the id itself). */
export function ruleName(ruleId: string): string {
  if (ruleId === ENGINE_TRUNCATED_RULE_ID) return t.alerts.engineTruncated.name;
  return t.rules.defs[ruleId as keyof typeof t.rules.defs]?.name ?? ruleId;
}
