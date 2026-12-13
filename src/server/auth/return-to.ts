/** Where a sign-in lands when no (valid) `returnTo` was given. */
export const DEFAULT_RETURN_TO = "/";

const BASE = "http://cyberworks.invalid";

/**
 * A safe local path for the post-sign-in redirect, or `DEFAULT_RETURN_TO`. Only same-origin, absolute-path
 * references survive: no scheme, no protocol-relative `//host`, no backslashes (browsers treat `/\host` as `//host`),
 * no control characters, nothing that resolves to another origin, and nothing under `/api/` (no redirect loops
 * into the auth endpoints). The result is re-serialised from the parsed URL, so it is normalised.
 */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return DEFAULT_RETURN_TO;
  if (!value.startsWith("/") || value.startsWith("//")) return DEFAULT_RETURN_TO;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return DEFAULT_RETURN_TO;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return DEFAULT_RETURN_TO;
  }
  if (url.origin !== BASE) return DEFAULT_RETURN_TO;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return DEFAULT_RETURN_TO;
  return `${url.pathname}${url.search}${url.hash}`;
}
