import "dotenv/config";
import { testDatabaseUrl } from "./db";

// Code that falls back to the root pool (`db` from @/db/client) must never touch the dev database in tests.
process.env.DATABASE_URL = testDatabaseUrl();
