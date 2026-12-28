import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { telegramSetupRoutes, type TelegramSetupRoutesOptions } from "./setup.js";

const token = `42:${"x".repeat(35)}`;

async function connect(body: object, fetching = true, offline = false) {
  const calls: string[] = [];
  let config: Record<string, unknown> | undefined;
  const server = Fastify();
  await server.register(telegramSetupRoutes, {
    betterAuthUrl: "http://localhost:3000",
    integrationService: {
      findByTypeAndExternalId: async () => null,
      create: async (_user: string, _type: string, cfg: Record<string, unknown>) => { config = cfg; return { id: "i1", config: cfg }; },
    },
    telegramService: {
      getMe: async () => ({ id: 42, is_bot: true, username: "ada_bot" }),
      setMyCommands: async () => {},
      setWebhook: async () => { calls.push("setWebhook"); },
    },
    platformBotService: { getToken: () => null, getMetadata: () => null },
    poller: fetching ? {
      takeOver: async () => { if (offline) throw new Error("offline"); calls.push("take over"); },
      start: (bot: { botId: string }) => { calls.push(`fetch ${bot.botId}`); },
    } : null,
    authHook: async (request: { user?: unknown }) => { request.user = { id: "u1" }; },
  } as unknown as TelegramSetupRoutesOptions);
  const res = await server.inject({ method: "POST", url: "/v1/integrations/telegram/connect", payload: { bot_token: token, ...body } });
  await server.close();
  return { status: res.statusCode, body: res.json(), config, calls };
}

describe("connecting a bot", () => {
  it("links it at once to the person it was made for", async () => {
    const r = await connect({ owner_tg_user_id: "7" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ linked: true, link_code: null, link_url: null });
    expect(r.config).toMatchObject({ owner_tg_user_id: "7" });
    expect(r.config).not.toHaveProperty("link_code");
    expect(r.calls).toEqual(["take over", "fetch 42"]);
  });

  it("gives a code when nobody is named, and a webhook when Telegram can reach us", async () => {
    const r = await connect({}, false);
    expect(r.body).toMatchObject({ linked: false, link_code: expect.stringMatching(/^[0-9A-F]{8}$/) });
    expect(r.config).not.toHaveProperty("owner_tg_user_id");
    expect(r.calls).toEqual(["setWebhook"]);
  });

  it("refuses an owner that is no Telegram user", async () => {
    for (const owner_tg_user_id of ["", "0", "-5", "ada", 7, null, ["7"]]) {
      const r = await connect({ owner_tg_user_id });
      expect([owner_tg_user_id, r.status, r.config]).toEqual([owner_tg_user_id, 400, undefined]);
    }
  });

  it("keeps nothing of a bot it couldn't take over", async () => {
    const r = await connect({}, true, true);
    expect([r.status, r.config, r.calls]).toEqual([502, undefined, []]);
  });
});
