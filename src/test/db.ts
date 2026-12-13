/**
 * Helpers for DB integration tests. Database: TEST_DATABASE_URL (created + migrated by global-setup.ts), default
 * `<DATABASE_URL db>_test`. Parallel agents: give each its own (`TEST_DATABASE_URL=…/watchworks_test_<agent>`).
 */
import { randomUUID } from "node:crypto";
import { createDb } from "@/db/client";

export function testDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) return explicit;
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("Set TEST_DATABASE_URL or DATABASE_URL to run DB tests");
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/^\//, "")}_test`;
  return url.toString();
}

export function createTestDb() {
  return createDb(testDatabaseUrl(), { max: 4, onnotice: () => {} });
}

export function uniq(prefix = "t") {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}
