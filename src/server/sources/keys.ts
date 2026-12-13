/**
 * Source (ingest) keys: `cw_` + 43 base64url chars (32 random bytes). Only the SHA-256 hex and the first 8 chars
 * (display prefix) are stored; the key itself is shown once.
 */
import { createHash, randomBytes } from "node:crypto";

export const KEY_PATTERN = /^cw_[A-Za-z0-9_-]{43}$/;
const BEARER_PATTERN = /^Bearer (cw_[A-Za-z0-9_-]{43})$/i;
export const KEY_PREFIX_LENGTH = 8;

export function generateKey(): string {
  return `cw_${randomBytes(32).toString("base64url")}`;
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function keyPrefix(key: string): string {
  return key.slice(0, KEY_PREFIX_LENGTH);
}

/** The key from an `Authorization: Bearer cw_…` header, or null when absent or malformed. */
export function parseBearer(header: string | null): string | null {
  if (!header) return null;
  const match = BEARER_PATTERN.exec(header.trim());
  return match ? match[1]! : null;
}
