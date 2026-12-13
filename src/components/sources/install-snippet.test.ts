import { describe, expect, it } from "vitest";
import { curlSnippet } from "./install-snippet";

describe("curlSnippet", () => {
  it("posts one custom.test event with the key as Bearer", () => {
    const s = curlSnippet("https://ww.example.pl", "ww_abc");
    expect(s).toContain('"https://ww.example.pl/api/ingest/events"');
    expect(s).toContain('-H "Authorization: Bearer ww_abc"');
    expect(s).toContain('\\"kind\\":\\"custom.test\\"');
  });
});
