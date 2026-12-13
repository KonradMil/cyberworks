import { describe, expect, it } from "vitest";
import { curlSnippet } from "./install-snippet";

describe("curlSnippet", () => {
  it("posts one custom.test event with the key as Bearer", () => {
    const s = curlSnippet("https://cw.example.pl", "cw_abc");
    expect(s).toContain('"https://cw.example.pl/api/ingest/events"');
    expect(s).toContain('-H "Authorization: Bearer cw_abc"');
    expect(s).toContain('\\"kind\\":\\"custom.test\\"');
  });
});
