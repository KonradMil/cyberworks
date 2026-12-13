import { describe, expect, it } from "vitest";
import { normaliseIp } from "./ip";

describe("normaliseIp", () => {
  it("keeps plain IPv4", () => {
    expect(normaliseIp("203.0.113.7")).toBe("203.0.113.7");
  });

  it("strips the IPv4-mapped IPv6 prefix", () => {
    expect(normaliseIp("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(normaliseIp("::FFFF:10.0.0.1")).toBe("10.0.0.1");
  });

  it("unmaps the hex and expanded forms of IPv4-mapped addresses", () => {
    expect(normaliseIp("::ffff:a00:1")).toBe("10.0.0.1");
    expect(normaliseIp("0:0:0:0:0:ffff:10.0.0.1")).toBe("10.0.0.1");
  });

  it("lowercases and canonicalises IPv6 so one address has one key", () => {
    expect(normaliseIp("2001:DB8::1")).toBe("2001:db8::1");
    expect(normaliseIp("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(normaliseIp("::1")).toBe("::1");
  });

  it("rejects garbage without throwing", () => {
    for (const raw of [
      "not-an-ip",
      "",
      " 10.0.0.1",
      "10.0.0.1 ",
      "010.0.0.1",
      "256.0.0.1",
      "10.0.0.1/24",
      "fe80::1%eth0",
      "1:2:3:4:5:6:7:8:9",
      "::ffff:999.0.0.1",
      "x".repeat(10_000),
    ]) {
      expect(normaliseIp(raw), raw).toBeNull();
    }
  });
});
