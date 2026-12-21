/**
 * Access-token verification (contract §2). Tokens are JWTs (RFC 9068) issued by the portal and verified locally with
 * its JWKS – never by calling the portal per request. `jose` does the cryptography; this module pins what is accepted
 * (issuer, audience, `typ`, asymmetric algorithms, lifetime ≤ 10 minutes) and reads the mikroapps claims.
 *
 * Error classification is by PROVENANCE: a failure of the key source (discovery / JWKS unreachable, timeout,
 * malformed answer) is `KeysUnavailableError` → 5xx, because a client must not throw a valid token away during a
 * portal outage. Everything else that fails during verification is the token's fault → `InvalidTokenError` → 401
 * (fail closed: a new jose error code can never turn a bad token into a 500).
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { brandClass, isNamedError } from "./cross-graph";

export const ORGANIZATION_CLAIM = "https://mikroapps.pl/claims/organization";
export const SUBJECT_TYPE_CLAIM = "https://mikroapps.pl/claims/subject_type";
export const ACCESS_TOKEN_TYP = "at+jwt";
/** Asymmetric only: a shared-secret algorithm would let any app that can verify also mint tokens. */
export const ACCESS_TOKEN_ALGORITHMS = ["RS256", "PS256", "ES256", "EdDSA"];
/** Contract §2: the portal never issues a longer-lived token. */
export const MAX_TOKEN_LIFETIME_SEC = 10 * 60;
export const CLOCK_TOLERANCE_SEC = 5;

export class KeysUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`portal keys unavailable: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "KeysUnavailableError";
  }
  static is(e: unknown): e is KeysUnavailableError {
    return e instanceof KeysUnavailableError || isNamedError(e, "KeysUnavailableError");
  }
}
brandClass(KeysUnavailableError, "KeysUnavailableError");

export class InvalidTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTokenError";
  }
  static is(e: unknown): e is InvalidTokenError {
    return e instanceof InvalidTokenError || isNamedError(e, "InvalidTokenError");
  }
}
brandClass(InvalidTokenError, "InvalidTokenError");

/** Key-lookup failures caused by the token itself (it names a key the portal does not have). */
const TOKEN_KEY_ERRORS = new Set(["ERR_JWKS_NO_MATCHING_KEY", "ERR_JWKS_MULTIPLE_MATCHING_KEYS", "ERR_JOSE_NOT_SUPPORTED"]);

/** Marks every failure of the key source itself, so `verify` can tell it apart from a bad token. */
function guardedKeys(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await keys(header, token);
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (typeof code === "string" && TOKEN_KEY_ERRORS.has(code)) throw e;
      throw new KeysUnavailableError(e);
    }
  };
}

export type SubjectType = "user" | "service" | "app";
export type OrganizationRole = "owner" | "admin" | "member";

export interface AccessToken {
  subject: string;
  subjectType: SubjectType;
  clientId: string;
  organizationId: string;
  /** Company role of a `user`; null for `service` / `app`. */
  organizationRole: OrganizationRole | null;
  scopes: ReadonlySet<string>;
}

const claimsSchema = z.object({
  sub: z.string().min(1).max(255),
  client_id: z.string().min(1).max(255),
  scope: z.string().max(4000).default(""),
  [SUBJECT_TYPE_CLAIM]: z.enum(["user", "service", "app"]),
  [ORGANIZATION_CLAIM]: z.object({
    id: z.uuid(),
    role: z.enum(["owner", "admin", "member"]).optional(),
  }),
});

export interface TokenVerifier {
  /**
   * Throws `InvalidTokenError` for anything that is not a valid access token addressed to this app, and
   * `KeysUnavailableError` when the keys could not be obtained (answered as 5xx).
   */
  verify(token: string): Promise<AccessToken>;
}

export interface TokenVerifierOptions {
  issuer: string;
  /** This app's API base = the token audience (`https://app.example/api/v1`). */
  audience: string;
  keys: JWTVerifyGetKey;
  now?: () => Date;
}

export function createTokenVerifier(opts: TokenVerifierOptions): TokenVerifier {
  const keys = guardedKeys(opts.keys);
  return {
    async verify(token) {
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer: opts.issuer,
          audience: opts.audience,
          typ: ACCESS_TOKEN_TYP,
          algorithms: ACCESS_TOKEN_ALGORITHMS,
          requiredClaims: ["exp", "iat", "sub"],
          clockTolerance: CLOCK_TOLERANCE_SEC,
          currentDate: opts.now?.(),
        }));
      } catch (e) {
        if (KeysUnavailableError.is(e)) throw e;
        throw new InvalidTokenError(e instanceof Error ? e.message : "token verification failed");
      }
      const { exp, iat } = payload as { exp: unknown; iat: unknown };
      if (typeof exp !== "number" || typeof iat !== "number") throw new InvalidTokenError("missing or malformed claims");
      if (exp - iat > MAX_TOKEN_LIFETIME_SEC) throw new InvalidTokenError("token lifetime is too long");
      const parsed = claimsSchema.safeParse(payload);
      if (!parsed.success) throw new InvalidTokenError("missing or malformed claims");
      const c = parsed.data;
      const subjectType = c[SUBJECT_TYPE_CLAIM];
      const org = c[ORGANIZATION_CLAIM];
      return {
        subject: c.sub,
        subjectType,
        clientId: c.client_id,
        organizationId: org.id.toLowerCase(),
        organizationRole: subjectType === "user" ? (org.role ?? null) : null,
        scopes: new Set(c.scope.split(" ").filter(Boolean)),
      };
    },
  };
}

/**
 * Keys from the portal: `jwks_uri` from discovery (once), then jose's remote JWKS (cached, re-fetched on an unknown
 * `kid`). A failed discovery is retried on the next request.
 */
export function portalKeys(issuer: string, fetchImpl: typeof fetch = fetch): JWTVerifyGetKey {
  let jwks: Promise<JWTVerifyGetKey> | null = null;
  const load = async (): Promise<JWTVerifyGetKey> => {
    const res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`portal discovery: ${res.status}`);
    const meta = (await res.json()) as { issuer?: unknown; jwks_uri?: unknown };
    if (meta.issuer !== issuer || typeof meta.jwks_uri !== "string") throw new Error("portal discovery: unexpected metadata");
    return createRemoteJWKSet(new URL(meta.jwks_uri));
  };
  return async (header, token) => {
    jwks ??= load().catch((e) => {
      jwks = null;
      throw e;
    });
    return (await jwks)(header, token);
  };
}
