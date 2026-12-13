/**
 * OpenID Connect client for the mikroapps portal (`openid-client` v6 + `jose`) – no hand-rolled protocol.
 * Contract: docs/integration-guide.md in the portal repository.
 *
 * - Discovery is cached for `DISCOVERY_TTL_MS` and re-fetched after a failure (never cached when it failed).
 *   The JWKS is cached by the libraries and re-fetched on an unknown `kid` (key rotation).
 * - ID tokens from the token endpoint are signature-checked too (`enableNonRepudiationChecks`), RS256 only.
 * - Tests inject `fetch` (a fake issuer) – see src/test/fake-issuer.ts.
 */
import * as client from "openid-client";
import { createRemoteJWKSet, customFetch as joseCustomFetch, jwtVerify, type JWTPayload } from "jose";
import { authConfigFromEnv, type AuthConfig } from "./config";

export const ORGANIZATION_CLAIM = "https://mikroapps.pl/claims/organization";
export const ORGANIZATION_HINT_PARAM = "organization_hint";
export const SCOPE = "openid profile email organization";
export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
/** Per-request timeout towards the portal (seconds) – a hanging portal must not hang WatchWorks pages. */
const HTTP_TIMEOUT_S = 5;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface OidcClientOptions extends Pick<AuthConfig, "issuer" | "clientId" | "clientSecret" | "redirectUri" | "postLogoutRedirectUri"> {
  /** Test hook: replaces `fetch` for discovery, token, JWKS. */
  fetch?: FetchLike;
  /** Clock for logout-token checks (tests). */
  now?: () => Date;
}

export interface AuthorizationRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
  organizationHint?: string;
  prompt?: "select_account";
}

export type TokenResult = client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;

export class OidcClient {
  private discovered: { config: client.Configuration; at: number } | null = null;
  private inflight: Promise<client.Configuration> | null = null;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(readonly options: OidcClientOptions) {}

  /** Discovered configuration (cached; refreshed every `DISCOVERY_TTL_MS`). */
  async configuration(): Promise<client.Configuration> {
    const now = Date.now();
    if (this.discovered && now - this.discovered.at < DISCOVERY_TTL_MS) return this.discovered.config;
    this.inflight ??= this.discover()
      .then((config) => {
        this.discovered = { config, at: Date.now() };
        this.jwks = null;
        return config;
      })
      .finally(() => {
        this.inflight = null;
      });
    try {
      return await this.inflight;
    } catch (err) {
      // Portal unreachable at the moment: keep using a stale configuration if we have one.
      if (this.discovered) return this.discovered.config;
      throw err;
    }
  }

  private async discover(): Promise<client.Configuration> {
    const { issuer, clientId, clientSecret } = this.options;
    const execute = new URL(issuer).protocol === "http:" ? [client.allowInsecureRequests] : [];
    const options: client.DiscoveryRequestOptions = { execute, timeout: HTTP_TIMEOUT_S };
    if (this.options.fetch) options[client.customFetch] = this.options.fetch as client.CustomFetch;
    const config = await client.discovery(
      new URL(issuer),
      clientId,
      { id_token_signed_response_alg: "RS256" },
      client.ClientSecretBasic(clientSecret),
      options,
    );
    config.timeout = HTTP_TIMEOUT_S;
    // Verify ID token signatures also for token-endpoint responses (the guide's "verify it at sign-in").
    client.enableNonRepudiationChecks(config);
    return config;
  }

  async authorizationUrl(req: AuthorizationRequest): Promise<URL> {
    const config = await this.configuration();
    const params: Record<string, string> = {
      redirect_uri: this.options.redirectUri,
      scope: SCOPE,
      state: req.state,
      nonce: req.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(req.codeVerifier),
      code_challenge_method: "S256",
    };
    if (req.organizationHint) params[ORGANIZATION_HINT_PARAM] = req.organizationHint;
    if (req.prompt) params.prompt = req.prompt;
    return client.buildAuthorizationUrl(config, params);
  }

  /** Code exchange: checks `iss` (RFC 9207), state, PKCE, ID token signature, issuer, audience, expiry, nonce. */
  async exchangeCode(callbackUrl: URL, checks: { state: string; nonce: string; codeVerifier: string }): Promise<TokenResult> {
    const config = await this.configuration();
    return client.authorizationCodeGrant(config, callbackUrl, {
      expectedState: checks.state,
      expectedNonce: checks.nonce,
      pkceCodeVerifier: checks.codeVerifier,
      idTokenExpected: true,
    });
  }

  async refresh(refreshToken: string): Promise<TokenResult> {
    return client.refreshTokenGrant(await this.configuration(), refreshToken);
  }

  /** Token revocation (RFC 7009) – best effort, e.g. for tokens of a sign-in that got no local session. */
  async revoke(refreshToken: string): Promise<void> {
    await client.tokenRevocation(await this.configuration(), refreshToken, { token_type_hint: "refresh_token" });
  }

  /** RP-initiated logout URL (`client_id` is always included, so it also works without an ID token). */
  async endSessionUrl(idTokenHint?: string): Promise<URL> {
    const config = await this.configuration();
    // `state` only marks the return (the landing page then says "signed out"); it carries nothing.
    const params: Record<string, string> = { post_logout_redirect_uri: this.options.postLogoutRedirectUri, state: "wylogowano" };
    if (idTokenHint) params.id_token_hint = idTokenHint;
    return client.buildEndSessionUrl(config, params);
  }

  /**
   * Back-Channel Logout 1.0 §2.6, exactly as the integration guide (§7) lists it – except the `jti` replay check,
   * which needs storage (backchannel.ts). Throws on any violation.
   */
  async verifyLogoutToken(token: string): Promise<LogoutTokenClaims> {
    const config = await this.configuration();
    const meta = config.serverMetadata();
    if (!meta.jwks_uri) throw new Error("issuer metadata without jwks_uri");
    if (!this.jwks) {
      this.jwks = createRemoteJWKSet(new URL(meta.jwks_uri), {
        timeoutDuration: HTTP_TIMEOUT_S * 1000,
        ...(this.options.fetch ? { [joseCustomFetch]: this.options.fetch } : {}),
      });
    }
    const { payload, protectedHeader } = await jwtVerify(token, this.jwks, {
      issuer: meta.issuer,
      audience: this.options.clientId,
      algorithms: ["RS256"],
      typ: "logout+jwt",
      maxTokenAge: "5 minutes",
      requiredClaims: ["iat", "exp", "jti", "sub", "sid", "events"],
      currentDate: this.options.now?.(),
    });
    if (protectedHeader.alg !== "RS256") throw new Error("logout token: alg must be RS256");
    const events = payload.events;
    if (!events || typeof events !== "object" || Array.isArray(events) || !(BACKCHANNEL_LOGOUT_EVENT in events)) {
      throw new Error("logout token: events claim without the back-channel logout event");
    }
    const event = (events as Record<string, unknown>)[BACKCHANNEL_LOGOUT_EVENT];
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("logout token: event must be a JSON object");
    if ("nonce" in payload) throw new Error("logout token: must not contain nonce");
    if (typeof payload.sid !== "string" || !payload.sid) throw new Error("logout token: sid missing");
    if (typeof payload.sub !== "string" || !payload.sub) throw new Error("logout token: sub missing");
    if (typeof payload.jti !== "string" || !payload.jti || payload.jti.length > 255) throw new Error("logout token: jti missing");
    return payload as LogoutTokenClaims;
  }
}

export interface LogoutTokenClaims extends JWTPayload {
  sub: string;
  sid: string;
  jti: string;
  exp: number;
  iat: number;
}

/** Is this a definitive refusal by the portal (`invalid_grant`), as opposed to "could not ask"? */
export function isInvalidGrant(err: unknown): boolean {
  return err instanceof client.ResponseBodyError && err.error === "invalid_grant";
}

/**
 * Errors that mean "the portal could not be asked / answered with a server problem" – the session survives within
 * the outage grace window. Everything else (invalid_grant, an ID token that fails validation, …) ends it.
 */
export function isPortalUnavailable(err: unknown): boolean {
  if (err instanceof client.ResponseBodyError) {
    return err.status >= 500 || err.error === "temporarily_unavailable" || err.error === "server_error";
  }
  if (err instanceof client.ClientError) {
    // A non-OAuth answer (e.g. a proxy's 502/503 HTML page): the library puts the Response in `cause`.
    const status = (err.cause as { status?: unknown } | undefined)?.status;
    return typeof status === "number" && status >= 500;
  }
  // fetch() failures (ECONNREFUSED, DNS, timeout → TypeError / AbortError / TimeoutError).
  return err instanceof TypeError || (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"));
}

const g = globalThis as unknown as { __watchworksOidc?: OidcClient };

/** The app's client, configured from the environment (lazy: `next build` does not need the variables). */
export function getOidcClient(): OidcClient {
  g.__watchworksOidc ??= new OidcClient(authConfigFromEnv());
  return g.__watchworksOidc;
}
