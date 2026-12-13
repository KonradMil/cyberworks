/**
 * Read models of the rules screen (Reguły): each rule with its enabled flag, effective params and a form description
 * generated from its zod `paramsSchema` (via JSON Schema – integers, numbers and string lists are enough for the
 * starter rules), plus the active mutes.
 */
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { mutes, operators, ruleSettings } from "@/db/schema";
import { RULES, resolveParams, type AnyRuleDef } from "@/server/rules/registry";

export type ParamField =
  | { name: string; type: "integer" | "number"; min?: number; max?: number; exclusiveMin?: boolean; value: number; defaultValue: number }
  | { name: string; type: "strings"; minItems?: number; value: string[]; defaultValue: string[] };

interface JsonSchemaProp {
  type?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  items?: { type?: string };
}

/** Largest bound worth showing (zod's `int()` adds ±2^53 − 1). */
const SAFE_BOUND = Number.MAX_SAFE_INTEGER;

/** Form fields of a rule's params, in schema order; params of unsupported types are skipped (not editable). */
export function paramFields(def: AnyRuleDef, params: Record<string, unknown>): ParamField[] {
  const schema = z.toJSONSchema(def.paramsSchema, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, JsonSchemaProp>;
  };
  const defaults = def.defaults as Record<string, unknown>;
  const fields: ParamField[] = [];
  for (const [name, prop] of Object.entries(schema.properties ?? {})) {
    if (prop.type === "integer" || prop.type === "number") {
      const min = prop.exclusiveMinimum ?? prop.minimum;
      fields.push({
        name,
        type: prop.type,
        ...(min !== undefined && Math.abs(min) < SAFE_BOUND ? { min } : {}),
        ...(prop.exclusiveMinimum !== undefined ? { exclusiveMin: true } : {}),
        ...(prop.maximum !== undefined && prop.maximum < SAFE_BOUND ? { max: prop.maximum } : {}),
        value: Number(params[name]),
        defaultValue: Number(defaults[name]),
      });
    } else if (prop.type === "array" && prop.items?.type === "string") {
      fields.push({
        name,
        type: "strings",
        ...(prop.minItems !== undefined ? { minItems: prop.minItems } : {}),
        value: Array.isArray(params[name]) ? (params[name] as string[]) : [],
        defaultValue: Array.isArray(defaults[name]) ? (defaults[name] as string[]) : [],
      });
    }
  }
  return fields;
}

export interface RuleView {
  id: string;
  severity: string;
  enabled: boolean;
  fields: ParamField[];
  /** Stored params were invalid and the defaults are in force. */
  storedInvalid: boolean;
}

export async function listRules(): Promise<RuleView[]> {
  const rows = await db.select().from(ruleSettings);
  const stored = new Map(rows.map((r) => [r.ruleId, r]));
  return RULES.map((def) => {
    const row = stored.get(def.id);
    const { params, error } = resolveParams(def, row?.params);
    return {
      id: def.id,
      severity: def.severity,
      enabled: row?.enabled ?? true,
      fields: paramFields(def, params as Record<string, unknown>),
      storedInvalid: error !== undefined,
    };
  });
}

export interface MuteView {
  id: string;
  ruleId: string;
  groupKey: string;
  until: Date | null;
  reason: string;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
}

/** Mutes still in force (no end, or ending after `now`), newest first. */
export async function listActiveMutes(now: Date = new Date()): Promise<MuteView[]> {
  return db
    .select({
      id: mutes.id,
      ruleId: mutes.ruleId,
      groupKey: mutes.groupKey,
      until: mutes.until,
      reason: mutes.reason,
      createdBy: mutes.createdBy,
      createdByName: operators.name,
      createdAt: mutes.createdAt,
    })
    .from(mutes)
    .leftJoin(operators, eq(operators.subject, mutes.createdBy))
    .where(and(or(isNull(mutes.until), gt(mutes.until, now))))
    .orderBy(desc(mutes.createdAt));
}
