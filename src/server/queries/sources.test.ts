import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { events, sources } from "@/db/schema";
import { INTERNAL_SOURCE_NAME } from "@/server/sources/service";
import { uniq } from "@/test/db";
import { getSource, listSources, sourceStatus } from "./sources";

const NOW = new Date("2027-06-01T12:00:00Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

afterAll(async () => {
  await closeDb();
});

describe("sourceStatus", () => {
  const base = { name: "app", expectedIntervalSeconds: 60, disabledAt: null, droppedRecently: false };

  it("is alive within 3× the expected interval and silent after it or when never seen", () => {
    expect(sourceStatus({ ...base, lastSeenAt: ago(180) }, NOW)).toBe("alive");
    expect(sourceStatus({ ...base, lastSeenAt: ago(181) }, NOW)).toBe("silent");
    expect(sourceStatus({ ...base, lastSeenAt: null }, NOW)).toBe("silent");
  });

  it("shows the worst: dropping only while it still reports, silent wins over dropping", () => {
    expect(sourceStatus({ ...base, lastSeenAt: ago(10), droppedRecently: true }, NOW)).toBe("dropping");
    expect(sourceStatus({ ...base, lastSeenAt: ago(1000), droppedRecently: true }, NOW)).toBe("silent");
  });

  it("marks CyberWorks' own source and disabled sources separately", () => {
    expect(sourceStatus({ ...base, name: INTERNAL_SOURCE_NAME, lastSeenAt: null }, NOW)).toBe("internal");
    expect(sourceStatus({ ...base, lastSeenAt: ago(10), disabledAt: ago(5) }, NOW)).toBe("disabled");
  });
});

describe("listSources / getSource", () => {
  it("derives dropping from custom.source.dropped events of the last 24 h only", async () => {
    const [recent, old, quiet] = await db
      .insert(sources)
      .values([
        { name: uniq("drop-recent"), kind: "server", environment: "production", lastSeenAt: ago(5) },
        { name: uniq("drop-old"), kind: "server", environment: "production", lastSeenAt: ago(5) },
        { name: uniq("never"), kind: "app", environment: "production" },
      ])
      .returning();
    await db.insert(events).values([
      { sourceId: recent!.id, id: randomUUID(), occurredAt: ago(3600), receivedAt: ago(3600), kind: "custom.source.dropped", severity: "warning" },
      { sourceId: old!.id, id: randomUUID(), occurredAt: ago(25 * 3600), receivedAt: ago(25 * 3600), kind: "custom.source.dropped", severity: "warning" },
    ]);
    const list = await listSources(NOW);
    const status = (id: string) => list.find((s) => s.id === id)?.status;
    expect(status(recent!.id)).toBe("dropping");
    expect(status(old!.id)).toBe("alive");
    expect(status(quiet!.id)).toBe("silent");
    // Worst first.
    expect(list.findIndex((s) => s.id === quiet!.id)).toBeLessThan(list.findIndex((s) => s.id === recent!.id));
    expect((await getSource(recent!.id, NOW))?.status).toBe("dropping");
  });

  it("returns null for unknown or malformed ids", async () => {
    expect(await getSource(randomUUID(), NOW)).toBeNull();
    expect(await getSource("not-a-uuid", NOW)).toBeNull();
  });
});
