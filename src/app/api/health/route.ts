/**
 * `GET /api/health` – public (`/api/*` is outside the session proxy), no data: `200 { db: "ok", rules: "ok" }`, or
 * `503` with the failing part set to `"fail"` (database unreachable or slower than 2 s; no `rules.run` finished in
 * the last 5 minutes, including a fresh deploy before the first run).
 *
 * External dead-man monitor: point an HTTP check (e.g. Healthchecks.io or Better Stack uptime) at
 * `https://<cyberworks host>/api/health` every 1–5 minutes, alerting on any non-200 status or timeout. This is what
 * catches CyberWorks itself being down – its own alerts cannot.
 */
import { checkHealth } from "@/server/ops/health";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const { status, body } = await checkHealth();
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
