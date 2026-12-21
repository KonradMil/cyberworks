/**
 * HTTP Basic credentials of an app's portal client (RFC 6749 §2.3.1): id and secret are each
 * `application/x-www-form-urlencoded` before they are joined with ":" and base64-encoded. Used for the token
 * endpoint, the events endpoint (§5.1 "encoded as for the token endpoint") and the portal services (§5a). A secret
 * with ":", "%", "+", "!", "'", "(", ")", "*", "~", spaces or non-ASCII characters would otherwise be read
 * differently by the portal – `encodeURIComponent` is NOT the same encoding.
 */
const formEncode = (s: string) => new URLSearchParams({ v: s }).toString().slice(2);

export function clientBasicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString("base64")}`;
}
