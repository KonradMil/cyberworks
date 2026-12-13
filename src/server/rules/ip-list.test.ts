import { describe, expect, it } from "vitest";
import { compileIpList, ipInList } from "./ip-list";

describe("ipInList", () => {
  it("matches plain IPv4 addresses and CIDR ranges", () => {
    expect(ipInList("203.0.113.7", ["203.0.113.7"])).toBe(true);
    expect(ipInList("203.0.113.8", ["203.0.113.7"])).toBe(false);
    expect(ipInList("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(ipInList("11.1.2.3", ["10.0.0.0/8"])).toBe(false);
    expect(ipInList("192.168.1.200", ["192.168.1.128/25"])).toBe(true);
    expect(ipInList("192.168.1.100", ["192.168.1.128/25"])).toBe(false);
  });

  it("matches IPv6 addresses and ranges in any notation", () => {
    expect(ipInList("2001:db8::1", ["2001:DB8:0::1"])).toBe(true);
    expect(ipInList("2001:db8:abcd::5", ["2001:db8::/32"])).toBe(true);
    expect(ipInList("2001:db9::5", ["2001:db8::/32"])).toBe(false);
  });

  it("normalises IPv4-mapped IPv6 before matching", () => {
    expect(ipInList("::ffff:10.0.0.1", ["10.0.0.0/8"])).toBe(true);
    expect(ipInList("10.0.0.1", ["::ffff:10.0.0.1"])).toBe(true);
  });

  it("does not mix families and ignores invalid entries and input", () => {
    expect(ipInList("10.0.0.1", ["::/0"])).toBe(false);
    expect(ipInList("10.0.0.1", ["garbage", "10.0.0.0/33", "10.0.0.0/x", ""])).toBe(false);
    expect(ipInList("garbage", ["0.0.0.0/0"])).toBe(false);
    expect(ipInList(null, ["0.0.0.0/0"])).toBe(false);
    expect(ipInList("10.0.0.1", [])).toBe(false);
  });

  it("compiled matcher can be reused", () => {
    const match = compileIpList(["10.0.0.0/8", "2001:db8::/32"]);
    expect(match("10.9.9.9")).toBe(true);
    expect(match("2001:db8::9")).toBe(true);
    expect(match("8.8.8.8")).toBe(false);
  });
});
