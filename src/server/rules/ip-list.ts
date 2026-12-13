/**
 * IP list matching for the `allowedIps` / `tunnelIps` settings: entries are plain IPv4/IPv6 addresses or CIDR
 * ranges (`10.0.0.0/8`, `2001:db8::/32`). Invalid entries are ignored. Addresses are normalised first
 * (see {@link normaliseIp}), so `::ffff:1.2.3.4` matches `1.2.3.0/24`.
 */
import { BlockList, isIP } from "node:net";
import { normaliseIp } from "@/server/ingest/ip";

export type IpMatcher = (ip: string | null | undefined) => boolean;

/**
 * One list entry in canonical form (`1.2.3.4`, `10.0.0.0/8`, `2001:db8::/32`), or null when it is neither a valid
 * address nor a valid CIDR range. The panel validates `allowedIps` / `tunnelIps` with this before saving.
 */
export function normaliseIpEntry(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const slash = trimmed.indexOf("/");
  if (slash === -1) return normaliseIp(trimmed);
  const base = normaliseIp(trimmed.slice(0, slash));
  const prefixText = trimmed.slice(slash + 1);
  if (!base || !/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  if (prefix > (isIP(base) === 6 ? 128 : 32)) return null;
  return `${base}/${prefix}`;
}

/** Compiles a list once for repeated checks. */
export function compileIpList(list: readonly string[]): IpMatcher {
  // One list per family: a single BlockList would match IPv4 against IPv6 ranges via mapped addresses (`::/0`).
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };
  let entries = 0;
  for (const raw of list) {
    const entry = normaliseIpEntry(raw);
    if (!entry) continue;
    const [base, prefixText] = entry.split("/") as [string, string | undefined];
    const family = isIP(base) === 6 ? "ipv6" : "ipv4";
    if (prefixText === undefined) lists[family].addAddress(base, family);
    else lists[family].addSubnet(base, Number(prefixText), family);
    entries++;
  }
  return (raw) => {
    if (entries === 0 || !raw) return false;
    const ip = normaliseIp(raw);
    if (!ip) return false;
    const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
    return lists[family].check(ip, family);
  };
}

/** True when `ip` equals an address in `list` or falls in one of its CIDR ranges. */
export function ipInList(ip: string | null | undefined, list: readonly string[]): boolean {
  return compileIpList(list)(ip);
}
