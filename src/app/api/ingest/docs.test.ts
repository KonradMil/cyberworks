/** The ingest documentation (`docs/ingest-api.md`) must name every value of the frozen contract it describes. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BATCH_MAX_EVENTS, EVENT_KINDS, FORBIDDEN_ATTRIBUTE_WORDS, SEVERITIES, type RejectReason } from "@/server/ingest/contract";
import type { IngestError } from "@/server/ingest/http";

const doc = readFileSync(fileURLToPath(new URL("../../../../docs/ingest-api.md", import.meta.url)), "utf8");

/** Every `RejectReason` / `IngestError`; `satisfies` makes the compiler flag a value added to the type but not here. */
const REJECT_REASONS = {
  invalid_entry: true,
  unknown_kind: true,
  reserved_kind: true,
  invalid_time: true,
  invalid_ip: true,
  attributes_too_large: true,
  forbidden_attribute: true,
} satisfies Record<RejectReason, true>;
const INGEST_ERRORS = { unauthorized: true, invalid_batch: true, payload_too_large: true, rate_limited: true } satisfies Record<
  IngestError,
  true
>;

describe("docs/ingest-api.md", () => {
  it.each([...EVENT_KINDS])("documents kind %s", (kind) => {
    expect(doc).toContain(`\`${kind}\``);
  });

  it.each([...SEVERITIES])("documents severity %s", (severity) => {
    expect(doc).toContain(`\`${severity}\``);
  });

  it.each(Object.keys(REJECT_REASONS))("documents reject reason %s", (reason) => {
    expect(doc).toContain(`\`${reason}\``);
  });

  it.each(Object.keys(INGEST_ERRORS))("documents batch error %s", (error) => {
    expect(doc).toContain(`\`${error}\``);
  });

  it.each([...FORBIDDEN_ATTRIBUTE_WORDS])("lists forbidden attribute word %s", (word) => {
    expect(doc).toContain(`\`${word}\``);
  });

  it("states that plurals of the forbidden words count and which kinds are reserved", () => {
    for (const plural of ["`emails`", "`tokens`", "`passwords`", "`cookies`", "`secrets`", "`sessions`"]) {
      expect(doc).toContain(plural);
    }
    expect(doc).toContain("`panel.*`");
    expect(doc).toContain("`custom.source.*`");
  });

  it("states the batch limit", () => {
    expect(doc).toContain(`1–${BATCH_MAX_EVENTS}`);
  });
});
