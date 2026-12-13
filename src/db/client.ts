/** Database client (Drizzle over postgres.js). Lazy: `next build` does not need DATABASE_URL. */
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Database = PostgresJsDatabase<Schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Either the root db or a transaction – helpers accept both. */
export type DbOrTx = Database | Transaction;

export function createDb(url: string, options: postgres.Options<{}> = {}) {
  const client = postgres(url, { max: 10, ...options });
  const db = drizzle(client, { schema, casing: "snake_case" });
  return { db, client };
}

const globalForDb = globalThis as unknown as { __watchworksDb?: ReturnType<typeof createDb> };

function getInstance() {
  if (!globalForDb.__watchworksDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    // Cached on globalThis so Next.js dev hot-reload does not open new pools.
    globalForDb.__watchworksDb = createDb(url);
  }
  return globalForDb.__watchworksDb;
}

/** Lazily-initialised root db. */
export const db: Database = new Proxy({} as Database, {
  get(_target, prop) {
    const target = getInstance().db;
    const value: unknown = Reflect.get(target, prop, target);
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
  },
});

export async function closeDb() {
  if (globalForDb.__watchworksDb) {
    await globalForDb.__watchworksDb.client.end();
    globalForDb.__watchworksDb = undefined;
  }
}
