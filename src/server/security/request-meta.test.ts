import { describe, expect, it } from "vitest";
import { clientIpFromForwardedFor } from "./request-meta";

describe("clientIpFromForwardedFor", () => {
  it("one trusted proxy: the entry it appended is the client; spoofed entries on the left are ignored", () => {
    expect(clientIpFromForwardedFor("6.6.6.6, 1.2.3.4", 1)).toBe("1.2.3.4");
  });
  it("two trusted proxies (CDN + load balancer): one step further left", () => {
    expect(clientIpFromForwardedFor("6.6.6.6, 1.2.3.4, 10.0.0.1", 2)).toBe("1.2.3.4");
  });
  it("no proxy (dev): the value Next.js set from the socket", () => {
    expect(clientIpFromForwardedFor("::1", 0)).toBe("::1");
  });
  it("never goes past the first entry and handles empty input", () => {
    expect(clientIpFromForwardedFor("1.2.3.4", 5)).toBe("1.2.3.4");
    expect(clientIpFromForwardedFor(null)).toBeNull();
    expect(clientIpFromForwardedFor(" , ")).toBeNull();
  });
});
