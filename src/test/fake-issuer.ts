/**
 * A fake mikroapps OpenID Provider for tests, served through an injected `fetch` (no network): discovery, JWKS,
 * token endpoint (authorization_code with PKCE S256 + client_secret_basic, refresh_token with rotation), revocation.
 * Tokens are really signed (RS256, own key pair), so `openid-client` / `jose` validate them for real; every
 * property a test may want to break (issuer, audience, expiry, nonce, signing key, claims) can be overridden.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWK, type CryptoKey } from "jose";
import { OidcClient } from "@/server/auth/oidc";

export const ISSUER = "https://portal.test/oidc";
export const CLIENT_ID = "watchworks";
export const CLIENT_SECRET = "test-client-secret-0123456789abcdefghijklmn";
export const APP_URL = "https://watchworks.test";
export const ORG_CLAIM = "https://mikroapps.pl/claims/organization";

export interface PortalUser {
  sub: string;
  email: string;
  email_verified?: boolean;
  name: string;
  sid: string;
  organization?: { id: string; name: string; slug: string; role: "owner" | "admin" | "member" } | null;
}

/** Overrides for one ID token (sign-in or refresh). */
export interface TokenTweaks {
  iss?: string;
  aud?: string | string[];
  /** Seconds relative to now (negative = already expired). */
  expIn?: number;
  iatOffset?: number;
  nonce?: string | null;
  /** Sign with a key that is not in the JWKS. */
  foreignKey?: boolean;
  /** Extra / replaced claims. */
  claims?: Record<string, unknown>;
}

interface CodeEntry {
  user: PortalUser;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string;
  tweaks: TokenTweaks;
  used: boolean;
}

export type RefreshMode = "ok" | "invalid_grant" | "down" | "server_error";

type KeyPair = { privateKey: CryptoKey; publicKey: CryptoKey; jwk: JWK };

async function keyPair(kid: string): Promise<KeyPair> {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" };
  return { privateKey, publicKey, jwk };
}

export class FakeIssuer {
  readonly codes = new Map<string, CodeEntry>();
  /** refresh token → current holder; rotated on use, reuse = invalid_grant. */
  readonly refreshTokens = new Map<string, { user: PortalUser; active: boolean }>();
  refreshMode: RefreshMode = "ok";
  /** Users as the portal currently sees them (refresh re-reads them: role changes, renames…). */
  readonly users = new Map<string, PortalUser>();
  requests: string[] = [];
  revoked: string[] = [];
  discoveryDown = false;

  private constructor(
    private readonly key: KeyPair,
    private readonly foreign: KeyPair,
  ) {}

  static async create(): Promise<FakeIssuer> {
    return new FakeIssuer(await keyPair("key-1"), await keyPair("rogue"));
  }

  /** `OidcClient` wired to this issuer. */
  client(opts: { now?: () => Date } = {}): OidcClient {
    return new OidcClient({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUri: `${APP_URL}/api/auth/callback`,
      postLogoutRedirectUri: `${APP_URL}/`,
      fetch: (url, init) => this.fetch(url, init),
      now: opts.now,
    });
  }

  user(over: Partial<PortalUser> = {}): PortalUser {
    const u: PortalUser = {
      sub: randomUUID(),
      email: `${randomBytes(4).toString("hex")}@example.com`,
      email_verified: true,
      name: "Anna Właścicielka",
      sid: randomUUID(),
      organization: { id: randomUUID(), name: "Salon Żaneta", slug: `salon-${randomBytes(3).toString("hex")}`, role: "owner" },
      ...over,
    };
    this.users.set(u.sub, u);
    return u;
  }

  /**
   * What the portal does between the authorization request and the redirect back: reads the request built by the
   * app, "signs the user in" and returns the callback URL (code, state, iss). The authorization request is checked
   * like the real provider would (PKCE S256, scope, redirect URI, client id).
   */
  authorize(authorizationUrl: URL, user: PortalUser, tweaks: TokenTweaks = {}, over: { state?: string; iss?: string } = {}): URL {
    const p = authorizationUrl.searchParams;
    if (p.get("response_type") !== "code") throw new Error("fake issuer: response_type must be code");
    if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge")) throw new Error("fake issuer: PKCE S256 required");
    if (!p.get("scope")?.split(" ").includes("openid")) throw new Error("fake issuer: openid scope missing");
    const code = randomBytes(16).toString("base64url");
    this.codes.set(code, {
      user,
      clientId: p.get("client_id")!,
      redirectUri: p.get("redirect_uri")!,
      codeChallenge: p.get("code_challenge")!,
      nonce: p.get("nonce")!,
      tweaks,
      used: false,
    });
    const cb = new URL(p.get("redirect_uri")!);
    cb.searchParams.set("code", code);
    cb.searchParams.set("state", over.state ?? p.get("state")!);
    cb.searchParams.set("iss", over.iss ?? ISSUER);
    return cb;
  }

  /** Error redirect (`?error=…&error_description=…&state=…`). */
  deny(authorizationUrl: URL, error: string, description?: string, state?: string): URL {
    const p = authorizationUrl.searchParams;
    const cb = new URL(p.get("redirect_uri")!);
    cb.searchParams.set("error", error);
    if (description) cb.searchParams.set("error_description", description);
    cb.searchParams.set("state", state ?? p.get("state")!);
    cb.searchParams.set("iss", ISSUER);
    return cb;
  }

  async idToken(user: PortalUser, nonce: string | undefined, tweaks: TokenTweaks = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000) + (tweaks.iatOffset ?? 0);
    const claims: Record<string, unknown> = {
      sub: user.sub,
      sid: user.sid,
      name: user.name,
      email: user.email,
      email_verified: user.email_verified ?? true,
      ...(user.organization ? { [ORG_CLAIM]: user.organization } : {}),
      ...(nonce && tweaks.nonce !== null ? { nonce: tweaks.nonce ?? nonce } : {}),
      ...tweaks.claims,
    };
    const key = tweaks.foreignKey ? this.foreign : this.key;
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: tweaks.foreignKey ? "key-1" : key.jwk.kid })
      .setIssuer(tweaks.iss ?? ISSUER)
      .setAudience(tweaks.aud ?? CLIENT_ID)
      .setIssuedAt(now)
      .setExpirationTime(now + (tweaks.expIn ?? 600))
      .sign(key.privateKey);
  }

  /** A back-channel logout token (valid unless tweaked). */
  async logoutToken(
    user: { sub: string; sid: string },
    tweaks: { iss?: string; aud?: string; typ?: string; iatOffset?: number; expIn?: number; foreignKey?: boolean; jti?: string; claims?: Record<string, unknown>; omit?: string[] } = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000) + (tweaks.iatOffset ?? 0);
    const claims: Record<string, unknown> = {
      sub: user.sub,
      sid: user.sid,
      events: { "http://schemas.openid.net/event/backchannel-logout": {} },
      jti: tweaks.jti ?? randomBytes(12).toString("base64url"),
      ...tweaks.claims,
    };
    for (const k of tweaks.omit ?? []) delete claims[k];
    const key = tweaks.foreignKey ? this.foreign : this.key;
    let jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "key-1", typ: tweaks.typ ?? "logout+jwt" })
      .setIssuer(tweaks.iss ?? ISSUER)
      .setAudience(tweaks.aud ?? CLIENT_ID)
      .setIssuedAt(now);
    if (!(tweaks.omit ?? []).includes("exp")) jwt = jwt.setExpirationTime(now + (tweaks.expIn ?? 120));
    return jwt.sign(key.privateKey);
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }

  private clientAuthOk(init: RequestInit): boolean {
    const auth = new Headers(init.headers).get("authorization") ?? "";
    if (!auth.startsWith("Basic ")) return false;
    const [id, secret] = Buffer.from(auth.slice(6), "base64").toString().split(":").map((x) => decodeURIComponent(x.replace(/\+/g, " ")));
    return id === CLIENT_ID && secret === CLIENT_SECRET;
  }

  private async tokenResponse(user: PortalUser, nonce: string | undefined, tweaks: TokenTweaks) {
    const refresh = randomBytes(24).toString("base64url");
    this.refreshTokens.set(refresh, { user, active: true });
    return {
      access_token: randomBytes(24).toString("base64url"),
      token_type: "Bearer",
      expires_in: 600,
      refresh_token: refresh,
      id_token: await this.idToken(user, nonce, tweaks),
      scope: "openid profile email organization",
    };
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(url);
    this.requests.push(`${init.method ?? "GET"} ${u.pathname}`);
    if (u.origin !== new URL(ISSUER).origin) throw new TypeError(`fake issuer: unexpected host ${u.origin}`);
    const path = u.pathname;
    if (path === "/oidc/.well-known/openid-configuration") {
      if (this.discoveryDown) throw new TypeError("fetch failed");
      return this.json(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/auth`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/me`,
        jwks_uri: `${ISSUER}/jwks`,
        end_session_endpoint: `${ISSUER}/session/end`,
        revocation_endpoint: `${ISSUER}/token/revocation`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        id_token_signing_alg_values_supported: ["RS256"],
        subject_types_supported: ["public"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        authorization_response_iss_parameter_supported: true,
        backchannel_logout_supported: true,
        backchannel_logout_session_supported: true,
        scopes_supported: ["openid", "profile", "email", "offline_access", "organization"],
      });
    }
    if (path === "/oidc/jwks") return this.json(200, { keys: [this.key.jwk] });
    if (path === "/oidc/token/revocation") {
      const body = new URLSearchParams(String(init.body));
      this.revoked.push(body.get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    if (path === "/oidc/token") {
      if (!this.clientAuthOk(init)) return this.json(401, { error: "invalid_client" });
      const body = new URLSearchParams(String(init.body));
      const grant = body.get("grant_type");
      if (grant === "authorization_code") {
        const entry = this.codes.get(body.get("code") ?? "");
        if (!entry || entry.used) return this.json(400, { error: "invalid_grant", error_description: "grant request is invalid" });
        entry.used = true;
        const challenge = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
        if (challenge !== entry.codeChallenge) return this.json(400, { error: "invalid_grant", error_description: "PKCE verification failed" });
        if (body.get("redirect_uri") !== entry.redirectUri) return this.json(400, { error: "invalid_grant", error_description: "redirect_uri mismatch" });
        return this.json(200, await this.tokenResponse(entry.user, entry.nonce, entry.tweaks));
      }
      if (grant === "refresh_token") {
        if (this.refreshMode === "down") throw new TypeError("fetch failed");
        if (this.refreshMode === "server_error") return new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
        const token = body.get("refresh_token") ?? "";
        const holder = this.refreshTokens.get(token);
        if (this.refreshMode === "invalid_grant" || !holder || !holder.active) {
          return this.json(400, { error: "invalid_grant", error_description: "grant request is invalid" });
        }
        holder.active = false; // rotation: the old token is spent
        const current = this.users.get(holder.user.sub) ?? holder.user;
        return this.json(200, await this.tokenResponse(current, undefined, {}));
      }
      return this.json(400, { error: "unsupported_grant_type" });
    }
    return this.json(404, { error: "not_found" });
  }
}
