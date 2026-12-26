/**
 * For the Better Auth CLI, which looks for this file (for example
 * `npx @better-auth/cli generate --config auth.ts`). The server doesn't use
 * it: it creates its tables with packages/core-server/src/auth/migrate.ts.
 */
import pg from "pg";
import { createSchemaAuth } from "./packages/core-server/src/auth/schema-config.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

export const auth = createSchemaAuth(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
