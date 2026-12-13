/**
 * Who may use the panel (spec §11). Authentication is mikroapps' (OIDC); access is decided here:
 * 1. the sign-in's company (`organization.id` of the ID token) must be `CYBERWORKS_ORGANIZATION_ID`, AND
 * 2. the `sub` must be in `operators` (keyed by `sub`, never by e-mail).
 * Bootstrap: while `operators` is empty, `CYBERWORKS_BOOTSTRAP_SUBJECT` is admitted and becomes the first operator.
 * Afterwards the list is managed with the CLI (`pnpm operators add|remove|list`, src/cli/operators.ts).
 * One role: every operator has the same rights.
 */
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { operators } from "@/db/schema";
import type { Identity } from "./claims";
import { operatorAccessConfigFromEnv } from "./config";

export type Operator = typeof operators.$inferSelect;

export type DenialReason = "wrong_organization" | "not_operator";

export type OperatorAccess = { ok: true; operator: Operator } | { ok: false; reason: DenialReason };

export async function resolveOperatorAccess(identity: Identity): Promise<OperatorAccess> {
  const config = operatorAccessConfigFromEnv();
  if (identity.organization.id !== config.organizationId) return { ok: false, reason: "wrong_organization" };

  const [existing] = await db.select().from(operators).where(eq(operators.subject, identity.sub)).limit(1);
  if (existing) return { ok: true, operator: existing };

  if (config.bootstrapSubject && identity.sub === config.bootstrapSubject) {
    // One statement: only inserts while the table is empty (a concurrent first sign-in of the same `sub` is a no-op).
    const inserted = await db.execute(sql`
      insert into ${operators} (subject, name)
      select ${identity.sub}, ${identity.name}
      where not exists (select 1 from ${operators})
      on conflict do nothing
      returning subject`);
    if (inserted.length > 0) console.info(`[auth] bootstrap: first operator ${identity.sub} added`);
    const [operator] = await db.select().from(operators).where(eq(operators.subject, identity.sub)).limit(1);
    if (operator) return { ok: true, operator };
  }
  return { ok: false, reason: "not_operator" };
}

/** Adds an operator or renames an existing one. */
export async function addOperator(subject: string, name: string, addedBy: string | null = null): Promise<Operator> {
  const [row] = await db
    .insert(operators)
    .values({ subject, name, addedBy })
    .onConflictDoUpdate({ target: operators.subject, set: { name } })
    .returning();
  return row!;
}

/** Removes an operator; their sessions end with them (FK cascade). Returns whether a row was removed. */
export async function removeOperator(subject: string): Promise<boolean> {
  const deleted = await db.delete(operators).where(eq(operators.subject, subject)).returning({ subject: operators.subject });
  return deleted.length > 0;
}

export async function listOperators(): Promise<Operator[]> {
  return db.select().from(operators).orderBy(asc(operators.addedAt), asc(operators.subject));
}
