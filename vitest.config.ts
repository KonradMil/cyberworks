import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Two projects (same pattern as @mikroapps/app-kit 0.5.0), so the pure tests never need Postgres:
 * - `unit` – every test file that does not touch the test database; no global setup (`pnpm test:unit`).
 * - `db` – files that use `@/test/db`, the root pool `@/db/client`, a real pg-boss (`getBoss`) or the database URL
 *   directly; the global setup creates and migrates the test database and FAILS loudly when Postgres is down
 *   (`pnpm test:db`).
 * Files are classified by their imports, so a new test lands in the right project without editing this list.
 */
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const USES_DB = /@\/test\/db["']|@\/db\/client["']|\bgetBoss\b|DATABASE_URL/;

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return testFiles(p);
    return e.name.endsWith(".test.ts") ? [relative(ROOT, p)] : [];
  });
}

const dbFiles = testFiles(join(ROOT, "src")).filter((f) => USES_DB.test(readFileSync(join(ROOT, f), "utf8")));

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // `server-only` throws outside React Server Components; tests run plain Node.
      "server-only": fileURLToPath(new URL("./src/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./src/test/setup.ts"],
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["src/**/*.test.ts"], exclude: dbFiles },
      },
      {
        extends: true,
        // DB integration tests share one database (TEST_DATABASE_URL); run files sequentially.
        test: { name: "db", include: dbFiles, globalSetup: ["./src/test/global-setup.ts"], fileParallelism: false },
      },
    ],
  },
});
