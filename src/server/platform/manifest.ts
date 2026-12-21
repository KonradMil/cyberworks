/**
 * The platform manifest of CyberWorks (portal docs/platform-contract.md §4, integration guide §14.2), served at
 * `GET {APP_URL}/api/v1/manifest`.
 *
 * CyberWorks offers nothing to other apps: no scopes, resources, actions or events. The manifest exists only so the
 * portal stores what CyberWorks CALLS – `requires: ["smsworks:messages:write"]` – because an app → app token to
 * SmsWorks is issued only for scopes in the caller's STORED manifest (alert SMS through SmsWorks,
 * `SMS_TRANSPORT=smsworks`, src/server/notify/smsworks.ts).
 *
 * The portal reads it from the app's registered API base (`pnpm apps:upsert --api-base-url {APP_URL}/api/v1`, then
 * `pnpm apps:manifest cyberworks` in the portal); `apiBase` here must equal that address.
 */
import { buildManifest, type Manifest } from "@mikroapps/app-kit/platform/manifest";
import { platformConfigFromEnv } from "@mikroapps/app-kit/platform/config";
import { SMSWORKS_WRITE_SCOPE } from "@mikroapps/app-kit/platform/smsworks";

/** The app key in the portal's registry (OIDC `client_id`). */
export const APP_KEY = "cyberworks";

/** Scopes of other apps CyberWorks asks for in app → app tokens. */
export const PLATFORM_REQUIRES: readonly string[] = [SMSWORKS_WRITE_SCOPE];

/** The manifest for this deployment (`apiBase` = `PLATFORM_API_AUDIENCE`, default `{APP_URL}/api/v1`). */
export function cyberworksManifest(env: Record<string, string | undefined> = process.env): Manifest {
  return buildManifest({
    app: APP_KEY,
    name: "CyberWorks",
    apiBase: platformConfigFromEnv(env).audience,
    scopes: [],
    resources: [],
    requires: PLATFORM_REQUIRES,
  });
}
