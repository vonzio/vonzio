import pg from "pg";
import { getMigrations } from "better-auth/db/migration";
import { createSchemaAuth } from "../auth/schema-config.js";
import { createDB, type DB } from "./index.js";
import { runMigrations } from "./migrations.js";
import { sql } from "drizzle-orm";

/**
 * Each test worker has a database of its own next to TEST_DATABASE_URL's, made
 * on first use, so that test files can run at the same time.
 */
async function workerDatabase(): Promise<string> {
  const base = new URL(process.env.TEST_DATABASE_URL ?? "postgres://vonzio:vonzio_dev@localhost:5432/vonzio_test");
  const name = `${base.pathname.slice(1)}_${process.env.VITEST_POOL_ID ?? "0"}`;
  const client = new pg.Client({ connectionString: base.href });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!rowCount) await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }
  base.pathname = `/${name}`;
  return base.href;
}

let url: Promise<string> | undefined;

/**
 * Creates a clean Postgres test database.
 * Drops and recreates the public schema, then runs all migrations: the
 * sign-in library's first, as before a server start (auth/migrate.ts).
 */
export async function createTestDB(): Promise<DB> {
  const handle = createDB(await (url ??= workerDatabase()));
  await handle.db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await handle.db.execute(sql`CREATE SCHEMA public`);
  await (await getMigrations(createSchemaAuth(handle.pool).options)).runMigrations();
  await runMigrations(handle);
  return handle;
}
