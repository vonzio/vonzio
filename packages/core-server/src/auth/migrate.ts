/**
 * Creates or updates Better Auth's tables. Runs before every server start
 * (scripts/start-prod.sh, scripts/start-dev.sh), because the server's own
 * migrations alter the "user" table. Does nothing when they are up to date.
 *
 * It uses the installed better-auth, so it needs no network and always
 * matches the version the server runs.
 */
import "dotenv/config";
import pg from "pg";
import { getMigrations } from "better-auth/db/migration";
import { createSchemaAuth } from "./schema-config.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString });
try {
  const { toBeCreated, toBeAdded, toBeAddedIndexes, runMigrations } = await getMigrations(createSchemaAuth(pool).options);
  const changes = [
    ...toBeCreated.map((t) => `table ${t.table}`),
    ...toBeAdded.map((t) => `${t.table}: ${Object.keys(t.fields).join(", ")}`),
    ...toBeAddedIndexes.map((i) => `index ${i.name}`),
  ];
  if (changes.length === 0) {
    console.log("   Up to date.");
  } else {
    await runMigrations();
    for (const change of changes) console.log(`   Added ${change}`);
  }
} finally {
  await pool.end();
}
