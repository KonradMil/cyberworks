/** Creates (if needed) and migrates the test database before the suite. */
import "dotenv/config";
import postgres from "postgres";
import { runMigrations } from "@/db/migrate";
import { testDatabaseUrl } from "./db";

export default async function setup() {
  const url = new URL(testDatabaseUrl());
  const dbName = url.pathname.replace(/^\//, "");
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const exists = await sql`select 1 from pg_database where datname = ${dbName}`;
    if (exists.length === 0) await sql.unsafe(`create database "${dbName.replace(/"/g, '""')}"`);
  } finally {
    await sql.end();
  }
  await runMigrations(url.toString());
}
