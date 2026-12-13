/**
 * IP normalisation for ingest. Rules, the `events.ip` index and `traffic_top_ips` key on the normalised form,
 * so one address must always produce the same string.
 */
import { SocketAddress, isIP } from "node:net";

const MAX_IP_LENGTH = 64;
const MAPPED_PREFIX = "::ffff:";

/**
 * Returns the canonical form of an IP address, or null if it is not a plain IPv4/IPv6 address.
 *
 * - IPv4 stays as is (Node's `isIP` already rejects leading zeros, ranges and whitespace).
 * - IPv6 is lowercased and compressed (RFC 5952, via `inet_ntop`), so `2001:DB8:0::1` → `2001:db8::1`.
 * - IPv4-mapped IPv6 (`::ffff:1.2.3.4`, `::ffff:102:304`, `0:0:0:0:0:ffff:1.2.3.4`) → `1.2.3.4`.
 * - Zone ids (`fe80::1%eth0`), CIDR suffixes and anything else → null. Never throws.
 */
export function normaliseIp(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_IP_LENGTH || raw.includes("%")) return null;
  const family = isIP(raw);
  if (family === 4) return raw;
  if (family !== 6) return null;
  let canonical: string;
  try {
    canonical = new SocketAddress({ address: raw, family: "ipv6" }).address.toLowerCase();
  } catch {
    return null;
  }
  if (canonical.startsWith(MAPPED_PREFIX)) {
    const v4 = canonical.slice(MAPPED_PREFIX.length);
    if (isIP(v4) === 4) return v4;
  }
  return isIP(canonical) === 6 ? canonical : null;
}
