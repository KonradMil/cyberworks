/** Back-channel logout route: an oversized body is refused before it is buffered (no database, no portal). */
import { describe, expect, it, vi } from "vitest";

const handled = vi.fn();
vi.mock("@/server/auth/backchannel", () => ({ handleBackchannelLogout: handled }));
vi.mock("@/server/auth/oidc", () => ({ getOidcClient: () => ({}) }));

const { POST } = await import("./route");

describe("POST /api/auth/backchannel-logout", () => {
  it("answers 413 to a chunked form body over 16 KiB without verifying anything", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled++ >= 1000) return c.close();
        c.enqueue(new Uint8Array(1024).fill(0x61));
      },
    });
    const req = new Request("https://app.test/api/auth/backchannel-logout", {
      method: "POST",
      body,
      duplex: "half",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    } as RequestInit);
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(pulled).toBeLessThan(50);
    expect(handled).not.toHaveBeenCalled();
  });
});
