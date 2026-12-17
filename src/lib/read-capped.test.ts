/** Capped body reads (copy of the app-kit 0.5.0 tests for `readBodyCapped` / `readTextCapped`; no database). */
import { describe, expect, it } from "vitest";
import { readBodyCapped, readTextCapped } from "./read-capped";

/** A chunked request (no Content-Length) streaming `chunks` chunks of `size` bytes; records how many were pulled. */
function chunked(chunks: number, size: number) {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled >= chunks) return c.close();
      pulled++;
      c.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
  const request = new Request("http://app.test/x", { method: "POST", body, duplex: "half" } as RequestInit);
  return { request, pulled: () => pulled };
}

describe("readBodyCapped", () => {
  it("returns the body within the cap (exactly at the cap too)", async () => {
    expect(await readTextCapped(new Request("http://app.test/x", { method: "POST", body: "hello" }), 5)).toBe("hello");
    const bytes = await readBodyCapped(new Request("http://app.test/x", { method: "POST", body: "żółw" }), 100);
    expect(new TextDecoder().decode(bytes!)).toBe("żółw");
  });

  it("returns an empty body for a request without one", async () => {
    expect(await readBodyCapped(new Request("http://app.test/x"), 5)).toEqual(new Uint8Array(0));
  });

  it("refuses a declared Content-Length above the cap without reading", async () => {
    const r = new Request("http://app.test/x", { method: "POST", body: "x".repeat(10), headers: { "content-length": "10" } });
    expect(await readBodyCapped(r, 5)).toBeNull();
  });

  it("stops reading a chunked body as soon as it exceeds the cap", async () => {
    const { request, pulled } = chunked(10_000, 1024); // would be ~10 MB
    expect(await readBodyCapped(request, 4096)).toBeNull();
    expect(pulled()).toBeLessThan(10);
  });

  it("joins several chunks in order", async () => {
    const { request } = chunked(3, 4);
    expect(await readTextCapped(request, 12)).toBe("a".repeat(12));
  });
});
