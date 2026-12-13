/**
 * All detection rules (spec §8) and their effective settings. Stored overrides (`rule_settings`) are merged over the
 * defaults and validated; an invalid stored override falls back to the defaults (and is logged), a disabled rule is
 * skipped.
 */
import { db, type DbOrTx } from "@/db/client";
import { ruleSettings } from "@/db/schema";
import { adminGranted } from "./defs/admin-granted";
import { adminNewCountry } from "./defs/admin-new-country";
import { crowdsecMultiServer } from "./defs/crowdsec-multi-server";
import { errors5xx } from "./defs/errors-5xx";
import { httpScanIp } from "./defs/http-scan-ip";
import { largeExport } from "./defs/large-export";
import { loginFailuresAccount } from "./defs/login-failures-account";
import { loginFailuresIp } from "./defs/login-failures-ip";
import { loginSuccessAfterFailures } from "./defs/login-success-after-failures";
import { serverworksReported } from "./defs/serverworks-reported";
import { sourceDropping } from "./defs/source-dropping";
import { sourceSilent } from "./defs/source-silent";
import { sshAdminOutsideTunnel } from "./defs/ssh-admin-outside-tunnel";
import { trapPaths } from "./defs/trap-paths";
import { webhookSignatures } from "./defs/webhook-signatures";
import { wpLoginBurst } from "./defs/wp-login-burst";
import type { EffectiveRule, RuleDef } from "./types";

// `any`: each rule has its own params type; the registry only pairs a def with params its own schema produced.
export type AnyRuleDef = RuleDef<any>;
export type AnyEffectiveRule = EffectiveRule<any>;

/** Spec §8 order (also the panel's order); `serverworks-reported` is spec §7b. */
export const RULES: readonly AnyRuleDef[] = [
  loginFailuresAccount,
  loginFailuresIp,
  loginSuccessAfterFailures,
  adminNewCountry,
  adminGranted,
  sshAdminOutsideTunnel,
  wpLoginBurst,
  httpScanIp,
  trapPaths,
  errors5xx,
  webhookSignatures,
  largeExport,
  sourceSilent,
  sourceDropping,
  crowdsecMultiServer,
  serverworksReported,
];

export const RULE_IDS: readonly string[] = RULES.map((r) => r.id);

export function getRule(id: string): AnyRuleDef | undefined {
  return RULES.find((r) => r.id === id);
}

/**
 * Params for a rule: `paramsSchema.parse({ ...defaults, ...stored })`. Invalid stored params → defaults plus the
 * validation error (callers log it; the panel can show it).
 */
export function resolveParams<P>(def: RuleDef<P>, stored: Record<string, unknown> | null | undefined): { params: P; error?: string } {
  const merged = { ...(def.defaults as Record<string, unknown>), ...(stored ?? {}) };
  const parsed = def.paramsSchema.safeParse(merged);
  if (parsed.success) return { params: parsed.data };
  return { params: def.defaults, error: parsed.error.message };
}

/** Enabled rules with their effective params, in {@link RULES} order. `now` is reserved for time-bound overrides. */
export async function effectiveRules(_now: Date, database: DbOrTx = db): Promise<AnyEffectiveRule[]> {
  const rows = await database.select().from(ruleSettings);
  const stored = new Map(rows.map((r) => [r.ruleId, r]));
  const result: AnyEffectiveRule[] = [];
  for (const def of RULES) {
    const row = stored.get(def.id);
    if (row && !row.enabled) continue;
    const { params, error } = resolveParams(def, row?.params);
    if (error) console.warn(`[rules] ${def.id}: invalid stored params, using defaults – ${error}`);
    result.push({ def, params });
  }
  return result;
}
