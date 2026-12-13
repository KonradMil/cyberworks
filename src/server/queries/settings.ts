/** Read models of the settings screen (Ustawienia): IP lists and notification recipients. */
import { asc } from "drizzle-orm";
import { db } from "@/db/client";
import { recipients } from "@/db/schema";
import { loadRuleSettings } from "@/server/rules/window";
import type { RuleSettingsValues } from "@/server/rules/types";

export type IpListKey = keyof RuleSettingsValues;
export const IP_LIST_KEYS = ["tunnelIps", "allowedIps"] as const satisfies readonly IpListKey[];

export async function getIpLists(): Promise<RuleSettingsValues> {
  return loadRuleSettings();
}

export type RecipientRow = typeof recipients.$inferSelect;

export async function listRecipients(): Promise<RecipientRow[]> {
  return db.select().from(recipients).orderBy(asc(recipients.name));
}
