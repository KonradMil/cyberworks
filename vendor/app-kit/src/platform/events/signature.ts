/**
 * Mikroapps webhook signatures (integration guide §11.3) – the scheme every app verifies identically:
 *
 *   Mikroapps-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>[,v1=…]
 *
 * The MAC is checked over the EXACT raw body (before any JSON parsing), against every configured secret (two during
 * a rotation) and every `v1` in the header, in constant time; the timestamp must be within ±5 minutes.
 * `signWebhook` produces the header (tests, fake portal).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "mikroapps-signature";
export const SIGNATURE_TOLERANCE_S = 300;

export type SignatureCheck = { ok: true; timestamp: number } | { ok: false; reason: "malformed" | "stale" | "mismatch" | "no_secret" };

export function verifySignature(
  rawBody: string,
  header: string | null | undefined,
  secrets: readonly string[],
  nowS = Math.floor(Date.now() / 1000),
  toleranceS = SIGNATURE_TOLERANCE_S,
): SignatureCheck {
  if (secrets.length === 0) return { ok: false, reason: "no_secret" };
  if (!header || header.length > 2048) return { ok: false, reason: "malformed" };
  let timestamp: number | null = null;
  const candidates: Buffer[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) candidates.push(Buffer.from(value, "hex"));
  }
  if (timestamp === null || candidates.length === 0) return { ok: false, reason: "malformed" };
  if (Math.abs(nowS - timestamp) > toleranceS) return { ok: false, reason: "stale" };
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest();
    for (const c of candidates) if (timingSafeEqual(expected, c)) return { ok: true, timestamp };
  }
  return { ok: false, reason: "mismatch" };
}

/** The header the portal sends (every secret signs; the first is the new one during a rotation). */
export function signWebhook(rawBody: string, secrets: readonly string[], nowS = Math.floor(Date.now() / 1000)): string {
  return [`t=${nowS}`, ...secrets.map((s) => `v1=${createHmac("sha256", s).update(`${nowS}.${rawBody}`, "utf8").digest("hex")}`)].join(",");
}

/** `MIKROAPPS_WEBHOOK_SECRET` – comma-separated (current first; both during a rotation). */
export function webhookSecretsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  return (env.MIKROAPPS_WEBHOOK_SECRET ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
