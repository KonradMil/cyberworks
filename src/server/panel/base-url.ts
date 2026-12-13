import "server-only";
import { headers } from "next/headers";
import { publicUrl } from "@/server/notify/alerts";

/**
 * Base URL sources send to (install snippets): `WATCHWORKS_PUBLIC_URL` / `APP_URL`; without them (local dev) the
 * host of the current request.
 */
export async function ingestBaseUrl(): Promise<string> {
  try {
    return publicUrl();
  } catch {
    const h = await headers();
    const host = h.get("host") ?? "localhost:3500";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
    return `${proto}://${host}`;
  }
}
