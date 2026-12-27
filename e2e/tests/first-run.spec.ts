import { test, expect, type Page } from "@playwright/test";

/**
 * The first-run critical path, exactly as a new self-hoster experiences it on
 * a fresh OSS install:
 *
 *   1. /setup  — create the lone admin account (the only signup an OSS
 *                instance ever offers; it 409s forever after). Setup signs
 *                the new admin in and lands on /onboarding directly.
 *   2. /login  — with the session cleared, sign in with those credentials;
 *                a signed-in user with zero profiles is routed into
 *                /onboarding (App.tsx → AppRoutesGuard).
 *   3. /onboarding — the "Connect a model" form renders.
 *
 * These three steps share ONE browser context (cookies/session persist across
 * them), so the suite is serial and reuses a single page. None of this touches
 * an LLM provider, so it's deterministic and free — the chat step (which does
 * need a provider) lives in chat.spec.ts behind a mock.
 *
 * Credentials are fixed; the suite requires a fresh DB, so there's no prior
 * admin to collide with. If you re-run against a dirty DB, step 1 will fail at
 * the /setup 409 — that's the signal to recreate the stack (`down -v`).
 */

const ADMIN = {
  name: "E2E Admin",
  email: "e2e-admin@vonzio.local",
  password: "e2e-smoke-pw-2026",
};

test.describe.serial("OSS first-run", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("setup wizard creates the admin and lands on onboarding", async () => {
    await page.goto("/setup");

    // The wizard only renders on a fresh DB. Once an admin exists the route
    // 409s and the app redirects to /login, so the "Create admin account"
    // button — unique to this page — is the right liveness check: its absence
    // means the DB isn't fresh. Fail with a hint rather than a vague timeout.
    const createBtn = page.getByRole("button", {
      name: /create admin account/i,
    });
    await expect(
      createBtn,
      "expected the /setup wizard — is the DB fresh? (recreate the stack with `down -v`)"
    ).toBeVisible();

    await page.getByPlaceholder("Your name").fill(ADMIN.name);
    await page.locator('input[type="email"]').fill(ADMIN.email);
    await page.locator('input[type="password"]').fill(ADMIN.password);
    await createBtn.click();

    // Setup signs the admin in and does a full window.location reload to
    // /onboarding. (It only falls back to /login if that sign-in fails.)
    await expect(page).toHaveURL(/\/onboarding/);
  });

  test("admin signs in and is routed into onboarding", async () => {
    // Drop the session setup just established so this exercises /login
    // for real rather than riding the existing cookie.
    await page.context().clearCookies();
    await page.goto("/login");
    await page.locator('input[type="email"]').fill(ADMIN.email);
    await page.locator('input[type="password"]').fill(ADMIN.password);
    await page.getByRole("button", { name: /sign in/i }).click();

    // A signed-in user with zero profiles lands on the onboarding wizard.
    await expect(page).toHaveURL(/\/onboarding/);
  });

  test("onboarding asks to connect a model", async () => {
    // Already at /onboarding from the previous step. We stop at the form:
    // submitting a key calls the provider, which chat.spec.ts covers behind a
    // mock.
    await expect(
      page.getByRole("heading", { name: /connect a model/i })
    ).toBeVisible();
    const provider = page.getByLabel("Provider");
    await expect(provider.locator("optgroup")).toHaveCount(3);
    await provider.selectOption({ label: "Google Gemini" });
    await expect(page.getByLabel("API key")).toBeVisible();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByText("API key is missing.")).toBeVisible();
  });
});
