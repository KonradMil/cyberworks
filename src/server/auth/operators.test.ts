import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { operators, sessions } from "@/db/schema";
import type { Identity } from "./claims";
import { addOperator, listOperators, removeOperator, resolveOperatorAccess } from "./operators";
import { createSession } from "./service";

const ORG = process.env.WATCHWORKS_ORGANIZATION_ID!;
const BOOTSTRAP = `bootstrap-${randomUUID()}`;

function identity(over: Partial<Omit<Identity, "organization">> & { organizationId?: string } = {}): Identity {
  const { organizationId, ...rest } = over;
  return {
    sub: randomUUID(),
    sid: randomUUID(),
    name: "Ola Operatorka",
    ...rest,
    organization: { id: organizationId ?? ORG, name: "Zespół mikroapps", slug: "zespol", role: "member" },
  };
}

beforeEach(async () => {
  await db.delete(operators);
  process.env.WATCHWORKS_BOOTSTRAP_SUBJECT = BOOTSTRAP;
});
afterEach(() => {
  delete process.env.WATCHWORKS_BOOTSTRAP_SUBJECT;
});
afterAll(async () => {
  await db.delete(operators);
  await closeDb();
});

describe("resolveOperatorAccess", () => {
  it("refuses a sign-in for another organization, even for a listed operator", async () => {
    const op = await addOperator(randomUUID(), "Ola");
    expect(await resolveOperatorAccess(identity({ sub: op.subject, organizationId: randomUUID() }))).toEqual({
      ok: false,
      reason: "wrong_organization",
    });
  });

  it("refuses the right organization with an unknown sub", async () => {
    await addOperator(randomUUID(), "Ola");
    expect(await resolveOperatorAccess(identity())).toEqual({ ok: false, reason: "not_operator" });
  });

  it("admits a listed operator of the right organization", async () => {
    const op = await addOperator(randomUUID(), "Ola");
    const access = await resolveOperatorAccess(identity({ sub: op.subject }));
    expect(access).toMatchObject({ ok: true, operator: { subject: op.subject, name: "Ola" } });
  });

  it("bootstrap: on an empty table the bootstrap subject is admitted and becomes the first operator", async () => {
    const access = await resolveOperatorAccess(identity({ sub: BOOTSTRAP, name: "Konrad" }));
    expect(access).toMatchObject({ ok: true, operator: { subject: BOOTSTRAP, name: "Konrad", addedBy: null } });
    expect((await listOperators()).map((o) => o.subject)).toEqual([BOOTSTRAP]);
    // Concurrent / repeated first sign-ins: still exactly one row.
    const again = await Promise.all([1, 2, 3].map(() => resolveOperatorAccess(identity({ sub: BOOTSTRAP }))));
    expect(again.every((a) => a.ok)).toBe(true);
    expect(await listOperators()).toHaveLength(1);
  });

  it("bootstrap: only for the right organization", async () => {
    const access = await resolveOperatorAccess(identity({ sub: BOOTSTRAP, organizationId: randomUUID() }));
    expect(access).toEqual({ ok: false, reason: "wrong_organization" });
    expect(await listOperators()).toHaveLength(0);
  });

  it("bootstrap is ignored once any operator exists", async () => {
    await addOperator(randomUUID(), "Ola");
    expect(await resolveOperatorAccess(identity({ sub: BOOTSTRAP }))).toEqual({ ok: false, reason: "not_operator" });
    expect(await listOperators()).toHaveLength(1);
  });

  it("without a bootstrap subject nobody gets in on an empty table", async () => {
    delete process.env.WATCHWORKS_BOOTSTRAP_SUBJECT;
    expect(await resolveOperatorAccess(identity({ sub: BOOTSTRAP }))).toEqual({ ok: false, reason: "not_operator" });
  });
});

describe("operator list (CLI)", () => {
  it("add is idempotent (renames), list is ordered, remove ends the operator's sessions", async () => {
    const sub = randomUUID();
    await addOperator(sub, "Ola", "cli");
    const renamed = await addOperator(sub, "Ola Nowak", "cli");
    expect(renamed).toMatchObject({ subject: sub, name: "Ola Nowak", addedBy: "cli" });
    await addOperator(randomUUID(), "Jan");
    expect((await listOperators()).map((o) => o.name)).toEqual(["Ola Nowak", "Jan"]);

    await createSession({
      subject: sub,
      organizationId: ORG,
      sid: randomUUID(),
      tokens: { access_token: "a", token_type: "bearer", refresh_token: "r", id_token: "i", expires_in: 600 } as never,
    });
    expect(await db.select().from(sessions).where(eq(sessions.subject, sub))).toHaveLength(1);
    expect(await removeOperator(sub)).toBe(true);
    expect(await removeOperator(sub)).toBe(false);
    expect(await db.select().from(sessions).where(eq(sessions.subject, sub))).toHaveLength(0);
  });
});
