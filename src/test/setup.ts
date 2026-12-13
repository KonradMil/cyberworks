import "dotenv/config";
import { testDatabaseUrl } from "./db";

// Code that falls back to the root pool (`db` from @/db/client) must never touch the dev database in tests.
process.env.DATABASE_URL = testDatabaseUrl();

// Auth secrets for tests (never the real ones): seal/encrypt keys and the panel's company.
process.env.CREDENTIALS_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.CYBERWORKS_ORGANIZATION_ID ??= "00000000-0000-4000-8000-00000000a11c";
