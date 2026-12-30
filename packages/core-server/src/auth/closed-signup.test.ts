import { afterEach, beforeEach, expect, it } from "vitest";
import { admin } from "better-auth/plugins";
import type { DB } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { createAuth } from "./better-auth.js";

let handle: DB;
beforeEach(async () => { handle = await createTestDB(); });
afterEach(() => handle.close());

it("lets an invited person in while public sign-up is closed", async () => {
  const auth = createAuth({
    REGISTRATION_ENABLED: false, BETTER_AUTH_SECRET: "a-secret-for-tests-of-32-characters", BETTER_AUTH_URL: "http://localhost:3000", CORS_ORIGIN: "http://localhost:3000",
  } as never, handle.pool, handle.db, undefined, [admin()]) as { api: Record<"signUpEmail" | "createUser", (args: { body: object }) => Promise<{ user?: { id: string } }>> };
  const person = { name: "Ada", email: "ada@example.com", password: "a-long-password" };
  await expect(auth.api.signUpEmail({ body: person })).rejects.toThrow();
  // What accepting an invite calls.
  expect((await auth.api.createUser({ body: { ...person, role: "user" } })).user?.id).toBeTruthy();
});
