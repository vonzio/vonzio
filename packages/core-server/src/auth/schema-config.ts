import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins";
import type pg from "pg";

/**
 * Better Auth, configured only for its tables (user, session, account,
 * verification). The app runs createAuth() in ./better-auth.ts; this mirrors
 * what decides the columns: the plugins that add some, and additionalFields.
 */
export function createSchemaAuth(database: pg.Pool) {
  return betterAuth({
    database,
    // It never serves a request: no warning about a missing base URL.
    logger: { level: "error" },
    secret: process.env.BETTER_AUTH_SECRET ?? "cli-migrate-placeholder-secret-min-32-x",
    emailAndPassword: { enabled: true },
    plugins: [admin()],
    user: {
      additionalFields: {
        role: { type: "string", defaultValue: "user" },
        feature_flags: { type: "string", defaultValue: "" },
      },
    },
  });
}
