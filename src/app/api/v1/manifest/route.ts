/**
 * `GET /api/v1/manifest` – public (`/api/*` is outside the session proxy; contract §4: a manifest is the app's static
 * description and holds no data). Only `requires` matters: see src/server/platform/manifest.ts.
 */
import { cyberworksManifest } from "@/server/platform/manifest";

export const dynamic = "force-dynamic";

export function GET(): Response {
  let manifest;
  try {
    manifest = cyberworksManifest();
  } catch (err) {
    // APP_URL / OIDC_ISSUER missing: a configuration error, never a half manifest.
    console.error(`[manifest] ${err instanceof Error ? err.message : String(err)}`);
    return Response.json({ error: "not_configured" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  return Response.json(manifest, { headers: { "cache-control": "no-store" } });
}
