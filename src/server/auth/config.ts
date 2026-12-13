/**
 * Sign-in configuration (mikroapps OpenID Connect provider) from the environment.
 *
 *   OIDC_ISSUER         e.g. http://localhost:3100/oidc (discovery: {issuer}/.well-known/openid-configuration)
 *   OIDC_CLIENT_ID      watchworks
 *   OIDC_CLIENT_SECRET  from the portal operator (`pnpm apps:upsert` there)
 *   APP_URL             this app's public base URL – redirect URI = {APP_URL}/api/auth/callback,
 *                       post-logout redirect URI = {APP_URL}/
 *   MIKROAPPS_URL       optional: portal base URL for links; default = the issuer without its `/oidc` path
 *   OIDC_REDIRECT_URI, OIDC_POST_LOGOUT_REDIRECT_URI
 *                       optional overrides (absolute URLs) when the registered URIs are not derived from APP_URL.
 *
 * Panel access (operators.ts):
 *   WATCHWORKS_ORGANIZATION_ID    the mikroapps company of our team; the ID token's organization must be this one
 *   WATCHWORKS_BOOTSTRAP_SUBJECT  `sub` admitted as the first operator while the `operators` table is empty
 */
export interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  appUrl: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
  /** Portal base URL (no trailing slash). */
  portalUrl: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is not set (sign-in through mikroapps – see .env.example)`);
  return v;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const issuer = required(env, "OIDC_ISSUER").replace(/\/+$/, "");
  const appUrl = required(env, "APP_URL").replace(/\/+$/, "");
  return {
    issuer,
    clientId: required(env, "OIDC_CLIENT_ID"),
    clientSecret: required(env, "OIDC_CLIENT_SECRET"),
    appUrl,
    redirectUri: absoluteOr(env, "OIDC_REDIRECT_URI", `${appUrl}/api/auth/callback`),
    postLogoutRedirectUri: absoluteOr(env, "OIDC_POST_LOGOUT_REDIRECT_URI", `${appUrl}/`),
    portalUrl: portalUrlFromEnv(env),
  };
}

function absoluteOr(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const v = env[name]?.trim();
  if (!v) return fallback;
  const u = URL.parse(v);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:") || u.hash) throw new Error(`${name} must be an absolute http(s) URL without fragment`);
  return u.toString();
}

/** Portal base URL for plain links (works without the client secret). */
export function portalUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.MIKROAPPS_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const issuer = env.OIDC_ISSUER?.trim();
  if (!issuer) return "http://localhost:3100";
  const url = new URL(issuer);
  url.pathname = url.pathname.replace(/\/oidc\/?$/, "") || "/";
  return url.toString().replace(/\/+$/, "");
}

/** Portal pages WatchWorks links to (paths documented in the portal README). */
export const PORTAL_PATHS = {
  home: "/",
  account: "/konto",
} as const;

export function portalLink(path: keyof typeof PORTAL_PATHS, env: NodeJS.ProcessEnv = process.env): string {
  const base = portalUrlFromEnv(env);
  return PORTAL_PATHS[path] === "/" ? `${base}/` : `${base}${PORTAL_PATHS[path]}`;
}

/** Panel access settings; read on every check so a changed variable applies without a code path cache. */
export function operatorAccessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): {
  organizationId: string;
  bootstrapSubject: string | null;
} {
  return {
    organizationId: required(env, "WATCHWORKS_ORGANIZATION_ID"),
    bootstrapSubject: env.WATCHWORKS_BOOTSTRAP_SUBJECT?.trim() || null,
  };
}
