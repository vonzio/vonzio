import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

/**
 * Idle-pause / resume round-trip (issue #333), against the same mock-LLM
 * overlay as chat.spec.ts but with SESSION_IDLE_PAUSE_SECS=10 (set by
 * `scripts/e2e-local.sh pause`):
 *
 *   1. chat round-trip (container running)
 *   2. close the tab (WS gone) → within ~pause-window + 30s sweep tick the
 *      SESSION container must be docker-PAUSED
 *   3. reopen the chat → resume unpauses it; send another message → reply
 *
 * Playwright specs run on the HOST, so we can interrogate docker directly to
 * assert the real container state — the whole point of the feature.
 */

const ADMIN = {
  name: "E2E Admin",
  email: "e2e-admin@vonzio.local",
  password: "e2e-smoke-pw-2026",
};
const MOCK_MODEL = process.env.MOCK_MODEL || "mock-model";
const MOCK_REPLY = process.env.MOCK_REPLY || "E2E pong";

function asArray(json: unknown): any[] {
  if (Array.isArray(json)) return json;
  const o = (json ?? {}) as Record<string, unknown>;
  return (o.profiles as any[]) ?? (o.data as any[]) ?? [];
}

function docker(...args: string[]): string {
  try {
    return execFileSync("docker", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return "";
  }
}

/** docker state of the session's container: "running" | "paused" | "" (gone). */
function sessionContainerState(sessionId: string): string {
  const id = docker(
    "ps", "-aq",
    "--filter", `label=vonzio-session-id=${sessionId}`,
  );
  if (!id) return "";
  return docker("inspect", "--format", "{{.State.Status}}", id.split("\n")[0]);
}

function sessionContainerId(sessionId: string): string {
  return docker("ps", "-aq", "--no-trunc", "--filter", `label=vonzio-session-id=${sessionId}`).split("\n")[0];
}

function serverId(): string {
  const project = process.env.COMPOSE_PROJECT_NAME ?? "vonzio-e2e-chat";
  return docker("ps", "-q", "--filter", `label=com.docker.compose.project=${project}`, "--filter", "label=com.docker.compose.service=server");
}

/** How many times the server gave a new container the conversation so far. */
function replays(): number {
  return docker("logs", serverId()).split("Replaying conversation transcript").length - 1;
}

/** Freeze a container behind Docker's back: it still says "running", but
 *  nothing in it runs and it can't be paused or resumed. That is what is left
 *  of a container after its runtime (Sysbox) restarted. */
function freeze(containerId: string): void {
  docker(
    "run", "--rm", "--privileged", "--pid=host", "--cgroupns=host", "-v", "/sys/fs/cgroup:/cg", "alpine:3.20",
    "sh", "-c", `echo 1 > "$(find /cg -type d -name '*${containerId}*' | head -1)/cgroup.freeze"`,
  );
  expect(docker("inspect", "--format", "{{.State.Status}}", containerId)).toBe("running");
  expect(docker("exec", containerId, "echo", "alive"), "the container should be frozen").not.toBe("alive");
}

test.describe.serial("idle-pause / resume round-trip (#333)", () => {
  test.skip(
    !process.env.VONZIO_E2E_PAUSE,
    "pause E2E needs the mock overlay + SESSION_IDLE_PAUSE_SECS=10 — run via `make e2e-pause`"
  );

  let page: Page;
  let sessionId: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
  });
  test.afterAll(async () => {
    await page.close().catch(() => {});
  });

  // Cold agent spawn + a >40s deliberate idle wait + resume round-trip.
  test.setTimeout(900_000);

  test("chat, idle-pause on disconnect, resume on return", async ({ browser }) => {
    // ── 1. Same setup as chat.spec.ts: admin, login, mock-backed profile ──
    const setup = await page.request.post("/api/setup", { data: ADMIN, failOnStatusCode: false });
    expect([200, 409]).toContain(setup.status());

    await page.goto("/login");
    await page.locator('input[type="email"]').fill(ADMIN.email);
    await page.locator('input[type="password"]').fill(ADMIN.password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login/);

    let profiles = asArray(await (await page.request.get("/v1/profiles")).json());
    if (!profiles.length) {
      const cred = await page.request.post("/v1/anthropic-keys", {
        data: { name: "mock-llm", provider: "ollama", api_key: "mock-key-ignored" },
      });
      expect(cred.ok(), `credential create failed: ${cred.status()}`).toBeTruthy();
      profiles = asArray(await (await page.request.get("/v1/profiles")).json());
    }
    const pid = profiles[0].id as string;
    // persistent_sessions=false: profiles default to persistent (workstation)
    // sessions, which pause on WORKSTATION_IDLE_PAUSE_SECS (24h) — this spec
    // exercises the #333 fast path for NON-persistent chats.
    const patch = await page.request.patch(`/v1/profiles/${pid}`, {
      data: { model: MOCK_MODEL, persistent_sessions: false },
    });
    expect(patch.ok(), `set-model failed: ${patch.status()}`).toBeTruthy();

    // ── 2. First round-trip: send a message, get the canned reply ──
    await page.goto("/");
    const input = page.getByPlaceholder(/message vonzio/i);
    await expect(input, "chat composer should be visible").toBeVisible({ timeout: 20_000 });
    await expect(async () => {
      await input.fill("ping");
      await input.press("Enter");
      await expect(page).toHaveURL(/\/w\//, { timeout: 5_000 });
    }).toPass({ timeout: 45_000 });
    await expect(page.getByText(MOCK_REPLY).first()).toBeVisible({ timeout: 180_000 });

    sessionId = page.url().split("/w/")[1].split(/[/?#]/)[0];
    expect(sessionId, "workspace/session id from URL").toBeTruthy();
    expect(sessionContainerState(sessionId)).toBe("running");

    // ── 3. Leave: close the page so the WS drops, then wait for the sweep ──
    // (SESSION_IDLE_PAUSE_SECS=10 + 30s sweep cadence → paused well under 90s)
    await page.close();
    await expect
      .poll(() => sessionContainerState(sessionId), {
        message: "session container should be docker-paused after idle",
        timeout: 120_000,
        intervals: [5_000],
      })
      .toBe("paused");

    // ── 4. Come back: reopening the chat must resume it seamlessly ──
    page = await browser.newPage();
    await page.goto("/login");
    await page.locator('input[type="email"]').fill(ADMIN.email);
    await page.locator('input[type="password"]').fill(ADMIN.password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto(`/w/${sessionId}`);
    // session.resume → resumeIfPaused unpauses the container.
    await expect
      .poll(() => sessionContainerState(sessionId), {
        message: "reopening the chat should unpause the container",
        timeout: 60_000,
        intervals: [2_000],
      })
      .toBe("running");

    // ── 5. Second round-trip on the resumed container ──
    const input2 = page.getByPlaceholder(/message vonzio/i);
    await expect(input2).toBeVisible({ timeout: 20_000 });
    await input2.fill("ping again");
    await input2.press("Enter");
    // Two canned replies now — the resumed turn produced a fresh one.
    await expect(page.getByText(MOCK_REPLY).nth(1)).toBeVisible({ timeout: 180_000 });
    expect(sessionContainerState(sessionId)).toBe("running");

    const reopen = async () => {
      page = await browser.newPage();
      await page.goto("/login");
      await page.locator('input[type="email"]').fill(ADMIN.email);
      await page.locator('input[type="password"]').fill(ADMIN.password);
      await page.getByRole("button", { name: /sign in/i }).click();
      await expect(page).not.toHaveURL(/\/login/);
      await page.goto(`/w/${sessionId}`);
    };
    const sendAndExpectReply = async (text: string, nth: number) => {
      const box = page.getByPlaceholder(/message vonzio/i);
      await expect(box).toBeVisible({ timeout: 20_000 });
      await box.fill(text);
      await box.press("Enter");
      await expect(page.getByText(MOCK_REPLY).nth(nth)).toBeVisible({ timeout: 180_000 });
    };

    // ── 6. Frozen container, found by the idle sweep: removed, chat kept ──
    await page.close();
    const second = sessionContainerId(sessionId);
    freeze(second);
    await expect
      .poll(() => sessionContainerId(sessionId), {
        message: "the sweep should remove a frozen container",
        timeout: 120_000,
        intervals: [5_000],
      })
      .toBe("");
    await reopen();
    await sendAndExpectReply("after the sweep", 2);
    expect(replays(), "the new container should be told the conversation so far").toBe(1);

    // ── 7. Frozen container, found by the next message: replaced ──
    await page.close();
    await expect
      .poll(() => sessionContainerState(sessionId), { timeout: 120_000, intervals: [5_000] })
      .toBe("paused");
    const third = sessionContainerId(sessionId);
    docker("unpause", third);
    freeze(third);
    await reopen();
    await sendAndExpectReply("before the sweep", 3);
    expect(sessionContainerId(sessionId)).not.toBe(third);
    expect(replays()).toBe(2);

    // ── 8. Server restart (an update): the chat still knows the conversation ──
    await page.close();
    docker("restart", serverId());
    await expect
      .poll(async () => (await fetch(`http://localhost:${process.env.SERVER_PORT ?? 3100}/health`).catch(() => null))?.ok ?? false, { timeout: 120_000 })
      .toBe(true);
    await expect(reopen, "the dashboard should be back").toPass({ timeout: 90_000 });
    await sendAndExpectReply("after a restart", 4);
    expect(replays()).toBe(3);
    // …and the agent resumes by itself from then on.
    await sendAndExpectReply("once more", 5);
    expect(replays()).toBe(3);
  });
});
