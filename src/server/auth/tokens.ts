/**
 * Secrets of the sign-in flow:
 * - the portal refresh token + last ID token of a session, AES-256-GCM encrypted at rest (`sessions.tokens`);
 * - the short-lived pre-login / "no access" cookies, sealed with AES-256-GCM.
 *
 * Both use keys derived (HKDF-SHA256, one label per purpose) from `CREDENTIALS_KEY` (32 bytes, base64), so a cookie
 * can never be decrypted as a stored token or vice versa.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

type Purpose = "session-tokens" | "login-state";

function derivedKey(purpose: Purpose, raw: string | undefined = process.env.CREDENTIALS_KEY): Buffer {
  if (!raw) throw new Error("CREDENTIALS_KEY is not set");
  const ikm = Buffer.from(raw, "base64");
  if (ikm.length !== 32) throw new Error("CREDENTIALS_KEY must be 32 bytes, base64-encoded");
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), `cyberworks/auth/${purpose}/v1`, 32));
}

export interface EncryptedPayload {
  v: 1;
  /** base64 12-byte IV */
  iv: string;
  /** base64 16-byte auth tag */
  tag: string;
  /** base64 ciphertext */
  data: string;
}

export interface SessionTokens {
  refreshToken: string;
  /** Last ID token – `id_token_hint` for RP-initiated logout. */
  idToken: string;
}

export function encryptSessionTokens(tokens: SessionTokens): EncryptedPayload {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derivedKey("session-tokens"), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function decryptSessionTokens(payload: EncryptedPayload): SessionTokens {
  if (payload.v !== 1) throw new Error(`Unsupported encrypted payload version: ${String(payload.v)}`);
  const decipher = createDecipheriv("aes-256-gcm", derivedKey("session-tokens"), Buffer.from(payload.iv, "base64"));
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(payload.data, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as SessionTokens;
}

/** AES-256-GCM, `base64url(iv | tag | ciphertext)`, the cookie name bound as additional authenticated data. */
export function seal(value: unknown, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derivedKey("login-state"), iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

/** `null` for anything that was not sealed by `seal` with the same AAD (tampered, truncated, other key). */
export function unseal<T>(sealed: string | undefined, aad: string): T | null {
  if (!sealed) return null;
  try {
    const buf = Buffer.from(sealed, "base64url");
    if (buf.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", derivedKey("login-state"), buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(buf.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** SHA-256 (hex) of a session cookie token – only this is stored. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}
