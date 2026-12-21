/**
 * Configuration from the environment – the variable names every app already uses:
 *
 *   OIDC_ISSUER              the portal issuer – also the issuer of API access tokens
 *   OIDC_CLIENT_ID / _SECRET the app's portal client (Basic credentials for events, portal services, app tokens)
 *   APP_URL                  this app's public base URL (object `url`s, default audience)
 *   PLATFORM_API_AUDIENCE    optional: the `aud` access tokens must carry; default {APP_URL}/api/v1
 *   PLATFORM_EVENTS_URL      optional: the portal's events endpoint; default {portal}/api/platform/v1/events
 *   PLATFORM_SERVICES_URL    optional: `{portal}/api/platform/v1`
 *   PLATFORM_PORTAL_URL      optional (TableWorks' name): the portal base WITHOUT /api/platform/v1
 *   MIKROAPPS_URL            optional (SignWorks' name): the portal base, used before deriving it from the issuer
 *   PLATFORM_APP_API_BASES   optional: `app=https://…/api/v1,…` – static API bases of other apps (else: catalogue)
 *
 * "{portal}" = PLATFORM_PORTAL_URL, else MIKROAPPS_URL, else the issuer without a trailing `/oidc`.
 * Readers are lazy functions so `next build` needs no environment.
 */
import { APP_KEY_RE } from "./refs";

export const API_BASE_PATH = "/api/v1";
export const PLATFORM_SERVICES_PATH = "/api/platform/v1";
export const PLATFORM_EVENTS_PATH = `${PLATFORM_SERVICES_PATH}/events`;

type Env = Record<string, string | undefined>;

function required(env: Env, name: string, what: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is not set (${what} – see docs/platform-contract.md)`);
  return v;
}

function httpUrl(name: string, raw: string): URL {
  const u = URL.parse(raw);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) throw new Error(`${name} must be an absolute http(s) URL`);
  return u;
}

const noSlash = (s: string) => s.replace(/\/+$/, "");

export interface PlatformConfig {
  issuer: string;
  /** The token audience = the manifest `apiBase`. */
  audience: string;
  /** No trailing slash. */
  appUrl: string;
}

export function platformConfigFromEnv(env: Env = process.env, apiBasePath = API_BASE_PATH): PlatformConfig {
  const appUrl = noSlash(required(env, "APP_URL", "platform API"));
  return {
    issuer: noSlash(required(env, "OIDC_ISSUER", "platform API")),
    audience: noSlash(env.PLATFORM_API_AUDIENCE?.trim() || `${appUrl}${apiBasePath}`),
    appUrl,
  };
}

/** The portal's base URL (scheme + host + optional path prefix, no trailing slash). */
export function portalBaseFromEnv(env: Env = process.env): string {
  const explicit = env.PLATFORM_PORTAL_URL?.trim() || env.MIKROAPPS_URL?.trim();
  if (explicit) return noSlash(httpUrl(env.PLATFORM_PORTAL_URL?.trim() ? "PLATFORM_PORTAL_URL" : "MIKROAPPS_URL", explicit).toString());
  const issuer = httpUrl("OIDC_ISSUER", required(env, "OIDC_ISSUER", "portal services"));
  return `${issuer.origin}${noSlash(issuer.pathname).replace(/\/oidc$/, "")}`;
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

export function clientCredentialsFromEnv(env: Env = process.env): ClientCredentials {
  return { clientId: required(env, "OIDC_CLIENT_ID", "portal client"), clientSecret: required(env, "OIDC_CLIENT_SECRET", "portal client") };
}

/** `{ endpoint, clientId, clientSecret }` of the outbox sender (§5.1). */
export function eventSenderConfigFromEnv(env: Env = process.env) {
  const explicit = env.PLATFORM_EVENTS_URL?.trim();
  const endpoint = explicit ? httpUrl("PLATFORM_EVENTS_URL", explicit).toString() : `${portalBaseFromEnv(env)}${PLATFORM_EVENTS_PATH}`;
  return { endpoint, ...clientCredentialsFromEnv(env) };
}

/** `{portal}/api/platform/v1` (§5a). */
export function servicesUrlFromEnv(env: Env = process.env): string {
  const explicit = env.PLATFORM_SERVICES_URL?.trim();
  if (explicit) return noSlash(httpUrl("PLATFORM_SERVICES_URL", explicit).toString());
  return `${portalBaseFromEnv(env)}${PLATFORM_SERVICES_PATH}`;
}

/** `key=url,key=url` → map; throws on a malformed entry (misconfiguration must not pass silently). */
export function parseApiBases(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const i = part.indexOf("=");
    const key = part.slice(0, i).trim();
    const url = URL.parse(part.slice(i + 1).trim());
    if (i < 1 || !APP_KEY_RE.test(key) || !url || (url.protocol !== "https:" && url.protocol !== "http:")) {
      throw new Error(`PLATFORM_APP_API_BASES: malformed entry "${part}" (expected app=https://…/api/v1)`);
    }
    out[key] = noSlash(url.toString());
  }
  return out;
}

/**
 * Everything the portal client needs (portal/client.ts) – or null when the app has no portal client configured
 * (OIDC_ISSUER / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET missing): features built on it switch off instead of crashing.
 */
export function portalClientConfigFromEnv(env: Env = process.env, opts: { ownApp: string; requires: readonly string[] }) {
  if (!env.OIDC_ISSUER?.trim() || !env.OIDC_CLIENT_ID?.trim() || !env.OIDC_CLIENT_SECRET?.trim()) return null;
  return {
    issuer: noSlash(env.OIDC_ISSUER.trim()),
    servicesUrl: servicesUrlFromEnv(env),
    ...clientCredentialsFromEnv(env),
    ownApp: opts.ownApp,
    requires: opts.requires,
    apiBases: parseApiBases(env.PLATFORM_APP_API_BASES),
  };
}
