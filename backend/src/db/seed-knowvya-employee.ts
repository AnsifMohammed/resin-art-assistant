/**
 * Knowvya employee-track demo seed (business_id = "knowvya-business-01").
 *
 *   npm run db:seed:knowvya-employee
 *
 * Runs, in order: employee profiles, login history, live presence.
 * Each step is idempotent. Run AFTER `npm run db:seed:knowvya` (that script
 * deletes every "demo-kv-" row, including the ones written here).
 * Refuses to run unless the target DB holds only the Knowvya business.
 */
import { readFileSync } from "node:fs";
import { config as loadEnv } from "dotenv";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema.ts";
import { businesses } from "./schema.ts";
import { run as seedProfiles } from "./seed-employee-profiles.ts";
import { run as seedLogins } from "./seed-employee-logins.ts";
import { run as seedPresence } from "./seed-employee-presence.ts";

loadEnv({ quiet: true });

const BUSINESS_ID = "knowvya-business-01";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set (backend/.env).");
  process.exit(1);
}
const caPath = process.env.DATABASE_CA_CERT;
const client = postgres(databaseUrl, {
  max: 2,
  prepare: false,
  connect_timeout: 15,
  idle_timeout: 20,
  ...(caPath ? { ssl: { ca: readFileSync(caPath, "utf8"), rejectUnauthorized: true } } : {}),
});
const db = drizzle(client, { schema });

async function main(): Promise<void> {
  const ids = (await db.select({ id: businesses.id }).from(businesses)).map((r) => r.id);
  if (ids.length !== 1 || ids[0] !== BUSINESS_ID) {
    throw new Error(`Refusing to seed: expected only business "${BUSINESS_ID}", found [${ids.join(", ")}].`);
  }
  await seedProfiles(db, BUSINESS_ID);
  console.log("Employee profiles seeded.");
  await seedLogins(db, BUSINESS_ID);
  console.log("Login history seeded.");
  await seedPresence(db, BUSINESS_ID);
  console.log("Presence seeded (online/idle rows are live for ~2 minutes unless the user's dashboard heartbeats).");
}

main()
  .catch((err) => {
    console.error("Employee seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end();
  });
