import { afterAll, describe, expect, it } from "vitest";
import { t } from "@/i18n";
import { createTestDb } from "@/test/db";

describe("CyberWorks skeleton (smoke)", () => {
  const { client } = createTestDb();
  afterAll(() => client.end());

  it("the test database is reachable and migrated (drizzle's journal table exists)", async () => {
    const [row] = await client<{ ok: number }[]>`select 1 as ok`;
    expect(row?.ok).toBe(1);
    const [journal] = await client<{ name: string | null }[]>`select to_regclass('drizzle.__drizzle_migrations')::text as name`;
    expect(journal?.name).toBe("drizzle.__drizzle_migrations");
  });

  it("the app's name is CyberWorks", () => {
    expect(t.app.name).toBe("CyberWorks");
  });
});
