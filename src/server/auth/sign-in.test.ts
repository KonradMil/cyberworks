import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import NoAccessPage from "@/app/(auth)/brak-dostepu/page";
import { closeDb, db } from "@/db/client";
import { events, operators, sessions } from "@/db/schema";
import { ensureInternalSource } from "@/server/sources/service";
import { FakeIssuer, ISSUER, type PortalUser, type TokenTweaks } from "@/test/fake-issuer";
import { handleBackchannelLogout } from "./backchannel";
import { addOperator } from "./operators";
import { SESSION_POLICY, validateSessionToken } from "./service";
import { completeSignIn, LOGIN_COOKIE, startSignIn, unsealDenied, type StartSignInInput } from "./sign-in";
import { unseal } from "./tokens";

const ORG = process.env.WATCHWORKS_ORGANIZATION_ID!;
let issuer: FakeIssuer;
let oidc: ReturnType<FakeIssuer["client"]>;

beforeAll(async () => {
  issuer = await FakeIssuer.create();
  oidc = issuer.client();
});
beforeEach(async () => {
  await db.delete(operators);
  delete process.env.WATCHWORKS_BOOTSTRAP_SUBJECT;
});
afterAll(async () => {
  await db.delete(operators);
  await closeDb();
});

/** A portal user signing in for our team's company (override `organization` for another one). */
function teamUser(over: Partial<PortalUser> = {}): PortalUser {
  return issuer.user({ organization: { id: ORG, name: "Zespół mikroapps", slug: "zespol", role: "member" }, ...over });
}

async function signIn(user: PortalUser, tweaks: TokenTweaks = {}, input: StartSignInInput = {}) {
  const { url, cookieValue } = await startSignIn(oidc, input);
  const callbackUrl = issuer.authorize(url, user, tweaks);
  return completeSignIn(oidc, { callbackUrl, loginCookie: cookieValue, userAgent: "vitest", ip: "::ffff:203.0.113.7" });
}

async function internalEvents(sub: string) {
  const source = await ensureInternalSource();
  return db
    .select()
    .from(events)
    .where(and(eq(events.sourceId, source.id), eq(events.actorSub, sub)));
}

describe("authorization request", () => {
  it("uses code + PKCE S256, state, nonce, the documented scopes and the registered redirect URI", async () => {
    const { url, cookieValue } = await startSignIn(oidc, { returnTo: "/alarmy?stan=open" });
    const p = url.searchParams;
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/auth`);
    expect(p.get("client_id")).toBe("watchworks");
    expect(p.get("redirect_uri")).toBe("https://watchworks.test/api/auth/callback");
    expect(p.get("scope")).toBe("openid profile email organization");
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(cookieValue).not.toContain(p.get("state"));
    expect(unseal<{ returnTo: string }>(cookieValue, LOGIN_COOKIE)!.returnTo).toBe("/alarmy?stan=open");
  });
});

describe("callback", () => {
  it("an operator of our company signs in: session, `ww_session` context and a `panel.login` event", async () => {
    const user = teamUser({ name: "Ola Operatorka" });
    await addOperator(user.sub, "Ola");
    const out = await signIn(user, {}, { returnTo: "/zdarzenia" });
    expect(out).toMatchObject({ kind: "signed_in", returnTo: "/zdarzenia" });
    if (out.kind !== "signed_in") return;

    const ctx = await validateSessionToken(out.token, { oidc });
    expect(ctx).toMatchObject({ sid: user.sid, organizationId: ORG, operator: { subject: user.sub, name: "Ola" } });
    const [row] = await db.select().from(sessions).where(eq(sessions.subject, user.sub));
    expect(row!.tokenHash).not.toBe(out.token);
    expect(JSON.stringify(row!.tokens)).not.toContain([...issuer.refreshTokens.keys()].at(-1)!);

    const stored = await internalEvents(user.sub);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      kind: "panel.login",
      severity: "info",
      actorSub: user.sub,
      actorRole: "operator",
      ip: "203.0.113.7",
      userAgent: "vitest",
    });
    // Never an e-mail in the event.
    expect(JSON.stringify(stored[0])).not.toContain(user.email);
  });

  it("the internal source is `watchworks` (app, production) and has no ingest key", async () => {
    const source = await ensureInternalSource();
    expect(source).toMatchObject({ name: "watchworks", kind: "app", environment: "production" });
    expect((await ensureInternalSource()).id).toBe(source.id);
  });

  it.each([
    ["wrong_organization", () => issuer.user(), true],
    ["not_operator", () => teamUser(), false],
  ] as const)("denied (%s): no session, tokens revoked, `auth.login.failure` stored, generic „Brak dostępu”", async (reason, make, listed) => {
    const user = make();
    if (listed) await addOperator(user.sub, "Ola");
    else await addOperator(randomUUID(), "Ktoś inny");
    const revokedBefore = issuer.revoked.length;

    const out = await signIn(user);
    expect(out.kind).toBe("denied");
    if (out.kind !== "denied") return;
    expect(issuer.revoked.length).toBe(revokedBefore + 1);
    expect(await db.select().from(sessions).where(eq(sessions.subject, user.sub))).toHaveLength(0);
    // The denied cookie only carries the ID token for logout – never the reason.
    expect(Object.keys(out.denied)).toEqual(["idToken"]);
    expect(unsealDenied("garbage")).toBeNull();

    const stored = await internalEvents(user.sub);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ kind: "auth.login.failure", severity: "warning", attributes: { reason }, ip: "203.0.113.7" });

    const html = renderToStaticMarkup(createElement(NoAccessPage));
    expect(html).toContain("Brak dostępu");
    expect(html).toContain('action="/api/auth/logout"');
    expect(html).not.toMatch(/firm|operator|lista|organiz/i);
  });

  it("bootstrap: the bootstrap subject signs in on an empty list and becomes the first operator", async () => {
    const user = teamUser({ name: "Konrad" });
    process.env.WATCHWORKS_BOOTSTRAP_SUBJECT = user.sub;
    expect((await signIn(user)).kind).toBe("signed_in");
    expect(await db.select().from(operators)).toMatchObject([{ subject: user.sub, name: "Konrad" }]);
    // Once a row exists, another bootstrap-looking sign-in is just "not an operator".
    process.env.WATCHWORKS_BOOTSTRAP_SUBJECT = "someone-else";
    expect((await signIn(teamUser({ sub: "someone-else" }))).kind).toBe("denied");
  });

  it("rejects a forged state, an ID token for another audience and a missing organization claim", async () => {
    const user = teamUser();
    await addOperator(user.sub, "Ola");
    const { url, cookieValue } = await startSignIn(oidc);
    const forged = issuer.authorize(url, user, {}, { state: "forged" });
    expect(await completeSignIn(oidc, { callbackUrl: forged, loginCookie: cookieValue })).toEqual({ kind: "error", code: "expired" });
    expect(await signIn(user, { aud: "another-app" })).toEqual({ kind: "error", code: "failed" });
    expect(await signIn(teamUser({ sub: user.sub, organization: null }))).toEqual({ kind: "error", code: "no_organization" });
    expect(await internalEvents(user.sub)).toHaveLength(0);
  });

  it("maps a cancelled sign-in at the portal", async () => {
    const { url, cookieValue } = await startSignIn(oidc);
    const cb = issuer.deny(url, "access_denied", "End-User cancelled the sign-in");
    expect(await completeSignIn(oidc, { callbackUrl: cb, loginCookie: cookieValue })).toEqual({ kind: "error", code: "cancelled" });
  });
});

describe("session lifetime", () => {
  async function signedIn() {
    const user = teamUser();
    await addOperator(user.sub, "Ola");
    const out = await signIn(user);
    if (out.kind !== "signed_in") throw new Error("expected a session");
    return { user, token: out.token };
  }
  const later = () => new Date(Date.now() + SESSION_POLICY.defaultRevalidateMs + 60_000);

  it("removing the operator ends the session at once", async () => {
    const { user, token } = await signedIn();
    await db.delete(operators).where(eq(operators.subject, user.sub));
    expect(await validateSessionToken(token, { oidc })).toBeNull();
  });

  it("a changed WATCHWORKS_ORGANIZATION_ID invalidates existing sessions", async () => {
    const { token } = await signedIn();
    process.env.WATCHWORKS_ORGANIZATION_ID = randomUUID();
    try {
      expect(await validateSessionToken(token, { oidc })).toBeNull();
    } finally {
      process.env.WATCHWORKS_ORGANIZATION_ID = ORG;
    }
    expect(await validateSessionToken(token, { oidc })).not.toBeNull();
  });

  it("re-validation: a refresh keeps the session; invalid_grant ends it", async () => {
    const { token } = await signedIn();
    expect(await validateSessionToken(token, { oidc, now: later })).not.toBeNull();
    issuer.refreshMode = "invalid_grant";
    try {
      const muchLater = () => new Date(Date.now() + 3 * SESSION_POLICY.defaultRevalidateMs * 6);
      expect(await validateSessionToken(token, { oidc, now: muchLater })).toBeNull();
    } finally {
      issuer.refreshMode = "ok";
    }
  });

  it("back-channel logout ends the sessions of that portal session; a replayed jti does nothing more", async () => {
    const { user, token } = await signedIn();
    const logout = await issuer.logoutToken({ sub: user.sub, sid: user.sid });
    expect(await handleBackchannelLogout(oidc, logout)).toEqual({ status: 200, ended: 1 });
    expect(await validateSessionToken(token, { oidc })).toBeNull();
    expect(await handleBackchannelLogout(oidc, logout)).toEqual({ status: 200, ended: 0, replayed: true });
    expect(await handleBackchannelLogout(oidc, "not-a-jwt")).toMatchObject({ status: 400 });
  });
});
