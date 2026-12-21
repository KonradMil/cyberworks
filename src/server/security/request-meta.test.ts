import { describe, expect, it } from "vitest";
import { clientIpFromForwardedFor, requestMetaFromHeaders } from "./request-meta";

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

describe("requestMetaFromHeaders", () => {
  it("never falls back to the client-controlled X-Real-IP", () => {
    const h = new Headers({ "x-forwarded-for": " , ", "x-real-ip": "6.6.6.6", "user-agent": "ua" });
    expect(requestMetaFromHeaders(h)).toEqual({ ip: null, userAgent: "ua" });
    expect(requestMetaFromHeaders(new Headers({ "x-real-ip": "6.6.6.6" })).ip).toBeNull();
  });

  it("takes the right-most entry by default", () => {
    expect(requestMetaFromHeaders(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" })).ip).toBe("203.0.113.7");
  });
});
