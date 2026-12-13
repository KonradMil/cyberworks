/**
 * Authorization code flow (+ PKCE, state, nonce) against the mikroapps portal – framework-agnostic; the route
 * handlers in src/app/api/auth/* only move cookies and redirects.
 *
 *   startSignIn()     → authorization URL + sealed pre-login cookie value (state, nonce, PKCE verifier, returnTo)
 *   completeSignIn()  → validates the callback, checks operator access (operators.ts), creates the local session and
 *                       records `panel.login` / `auth.login.failure` (audit.ts)
 */
import { createHash } from "node:crypto";
import * as client from "openid-client";
import { recordDeniedSignIn, recordPanelLogin } from "./audit";
import { identityFromClaims, MissingOrganizationError } from "./claims";
import { isPortalUnavailable, type OidcClient, type TokenResult } from "./oidc";
import { resolveOperatorAccess } from "./operators";
import { safeReturnTo } from "./return-to";
import { createSession } from "./service";
import { seal, unseal } from "./tokens";

/**
 * Pre-login cookies: httpOnly, SameSite from `cookieBase`, 10 minutes, path `/api/auth`. ONE COOKIE PER SIGN-IN,
 * named after its `state` (`ww_oidc_login_<hash of state>`), so sign-ins started in parallel tabs do not overwrite
 * each other; the callback picks the cookie by the returned `state`. At most `MAX_PARALLEL_SIGN_INS` are kept.
 * `LOGIN_COOKIE` is the name prefix and the sealing AAD.
 */
export const LOGIN_COOKIE = "ww_oidc_login";
export const LOGIN_STATE_TTL_S = 10 * 60;
export const MAX_PARALLEL_SIGN_INS = 5;

export function loginCookieName(state: string): string {
  return `${LOGIN_COOKIE}_${createHash("sha256").update(state).digest("base64url").slice(0, 16)}`;
}

export function isLoginCookieName(name: string): boolean {
  return name.startsWith(`${LOGIN_COOKIE}_`);
}

/**
 * Pre-login cookies to delete before a new sign-in adds one: unreadable or expired ones, then the oldest until at
 * most `MAX_PARALLEL_SIGN_INS - 1` remain.
 */
export function loginCookiesToDrop(cookies: ReadonlyArray<{ name: string; value: string }>, now = Date.now()): string[] {
  const drop: string[] = [];
  const live: Array<{ name: string; createdAt: number }> = [];
  for (const c of cookies) {
    if (!isLoginCookieName(c.name)) continue;
    const st = unseal<LoginState>(c.value, LOGIN_COOKIE);
    if (!st || now - st.createdAt > LOGIN_STATE_TTL_S * 1000) drop.push(c.name);
    else live.push({ name: c.name, createdAt: st.createdAt });
  }
  live.sort((a, b) => a.createdAt - b.createdAt);
  while (live.length > MAX_PARALLEL_SIGN_INS - 1) drop.push(live.shift()!.name);
  return drop;
}

/**
 * Short-lived cookie for the "no access" page: only the ID token for its logout button (so another mikroapps account
 * can be used). The reason is deliberately NOT carried – the page does not say which check failed.
 */
export const DENIED_COOKIE = "ww_oidc_denied";
export const DENIED_TTL_S = 10 * 60;

interface LoginState {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  /** epoch ms */
  createdAt: number;
}

export interface DeniedState {
  idToken: string | null;
}

export interface StartSignInInput {
  returnTo?: unknown;
  /** Always show the portal's account/company picker. */
  selectAccount?: boolean;
}

export async function startSignIn(oidc: OidcClient, input: StartSignInInput = {}, now = Date.now()) {
  const state: LoginState = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    codeVerifier: client.randomPKCECodeVerifier(),
    returnTo: safeReturnTo(input.returnTo),
    createdAt: now,
  };
  const url = await oidc.authorizationUrl({
    state: state.state,
    nonce: state.nonce,
    codeVerifier: state.codeVerifier,
    prompt: input.selectAccount ? "select_account" : undefined,
  });
  return { url, cookieName: loginCookieName(state.state), cookieValue: seal(state, LOGIN_COOKIE) };
}

/** Error pages of the callback (Polish texts in `t.auth.signInError`). */
export type SignInErrorCode =
  /** User cancelled at the portal (picker). */
  | "cancelled"
  /** The app is not enabled for any of the user's companies. */
  | "app_not_enabled"
  /** The user does not belong to any company yet. */
  | "no_company"
  /** Missing/expired/mismatched pre-login state (old tab, cookie gone, forged callback). */
  | "expired"
  /** The ID token carried no organization claim. */
  | "no_organization"
  /** The portal could not be reached. */
  | "unavailable"
  /** Anything else (protocol / validation error) – details only in the server log. */
  | "failed";

export const SIGN_IN_ERROR_CODES: readonly SignInErrorCode[] = [
  "cancelled",
  "app_not_enabled",
  "no_company",
  "expired",
  "no_organization",
  "unavailable",
  "failed",
];

export type CallbackOutcome =
  | { kind: "signed_in"; token: string; expiresAt: Date; returnTo: string }
  | { kind: "denied"; denied: DeniedState }
  | { kind: "error"; code: SignInErrorCode };

const ACCESS_DENIED_DESCRIPTIONS: Record<string, SignInErrorCode> = {
  "End-User cancelled the sign-in": "cancelled",
  "The application is not enabled for any of the user's companies": "app_not_enabled",
  "The user does not belong to any company": "no_company",
};

export interface CompleteSignInInput {
  callbackUrl: URL;
  loginCookie: string | undefined;
  userAgent?: string | null;
  ip?: string | null;
}

export async function completeSignIn(
  oidc: OidcClient,
  input: CompleteSignInInput,
  deps: { now?: () => Date } = {},
): Promise<CallbackOutcome> {
  const now = deps.now?.() ?? new Date();
  const login = unseal<LoginState>(input.loginCookie, LOGIN_COOKIE);
  const params = input.callbackUrl.searchParams;

  // Always check state first – also for error responses (a forged error must not show our pages as if real).
  if (!login || now.getTime() - login.createdAt > LOGIN_STATE_TTL_S * 1000 || params.get("state") !== login.state) {
    return { kind: "error", code: "expired" };
  }

  const error = params.get("error");
  if (error) {
    const description = params.get("error_description") ?? "";
    console.info(`[auth] authorization error: ${error} – ${description}`);
    if (error === "access_denied") return { kind: "error", code: ACCESS_DENIED_DESCRIPTIONS[description] ?? "cancelled" };
    return { kind: "error", code: "failed" };
  }

  let tokens: TokenResult;
  try {
    tokens = await oidc.exchangeCode(input.callbackUrl, {
      state: login.state,
      nonce: login.nonce,
      codeVerifier: login.codeVerifier,
    });
  } catch (err) {
    if (isPortalUnavailable(err)) {
      console.warn(`[auth] callback: portal unavailable (${(err as Error).message})`);
      return { kind: "error", code: "unavailable" };
    }
    console.warn(`[auth] callback rejected: ${(err as Error).name}: ${(err as Error).message}`);
    return { kind: "error", code: "failed" };
  }

  let identity;
  try {
    identity = identityFromClaims(tokens.claims() as Record<string, unknown> | undefined);
  } catch (err) {
    console.warn(`[auth] callback: ${(err as Error).message}`);
    await revokeQuietly(oidc, tokens);
    return { kind: "error", code: err instanceof MissingOrganizationError ? "no_organization" : "failed" };
  }

  const meta = { sub: identity.sub, ip: input.ip, userAgent: input.userAgent, now };
  const access = await resolveOperatorAccess(identity);
  if (!access.ok) {
    console.info(`[auth] sign-in denied for ${identity.sub}: ${access.reason}`);
    await revokeQuietly(oidc, tokens);
    await recordDeniedSignIn({ ...meta, reason: access.reason });
    return { kind: "denied", denied: { idToken: tokens.id_token ?? null } };
  }

  const session = await createSession(
    {
      subject: access.operator.subject,
      organizationId: identity.organization.id,
      sid: identity.sid,
      tokens,
      userAgent: input.userAgent,
      ip: input.ip,
    },
    { now: () => now },
  );
  await recordPanelLogin(meta);
  return { kind: "signed_in", token: session.token, expiresAt: session.expiresAt, returnTo: login.returnTo };
}

/** No local session will use these tokens: give the refresh token back (best effort). */
async function revokeQuietly(oidc: OidcClient, tokens: TokenResult): Promise<void> {
  if (!tokens.refresh_token) return;
  try {
    await oidc.revoke(tokens.refresh_token);
  } catch {
    // The grant expires on its own; nothing else to do.
  }
}

export function sealDenied(denied: DeniedState): string {
  return seal(denied, DENIED_COOKIE);
}

export function unsealDenied(value: string | undefined): DeniedState | null {
  return unseal<DeniedState>(value, DENIED_COOKIE);
}
