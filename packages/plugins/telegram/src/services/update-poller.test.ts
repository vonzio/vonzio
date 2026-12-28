import { describe, expect, it } from "vitest";
import type { TelegramService } from "./telegram-service.js";
import { UpdatePoller, usesPolling, type PolledBot } from "./update-poller.js";

const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
const bot: PolledBot = { botId: "42", token: "t", secret: "s" };

/** Each answer of getUpdates in turn, then it waits for ever. */
function setup(answers: Array<number[] | Error | Promise<number[]>>, opts: { status?: number; webhook?: string } = {}) {
  const calls: Array<number | undefined> = [];
  const delivered: number[] = [];
  const waits: number[] = [];
  const events: string[] = [];
  const telegram = {
    deleteWebhook: async () => { events.push("deleteWebhook"); },
    getWebhookUrl: async () => opts.webhook ?? "",
    getUpdates: async (_token: string, offset?: number) => {
      calls.push(offset);
      const next = answers.shift();
      if (!next) return new Promise(() => {});
      if (next instanceof Error) throw next;
      return (await next).map((update_id) => ({ update_id }));
    },
  } as unknown as TelegramService;
  const poller = new UpdatePoller(telegram, async (_bot, u) => { delivered.push((u as { update_id: number }).update_id); return opts.status ?? 200; }, log, async (ms) => { waits.push(ms); });
  return { poller, calls, delivered, waits, events };
}
const settle = () => new Promise((done) => setTimeout(done, 20));

describe("usesPolling", () => {
  it("is for an address Telegram can't reach", () => {
    for (const url of ["http://localhost:3000", "http://192.168.1.5:3000", "https://localhost", "https://vonzio.local", "http://example.com"]) expect([url, usesPolling("auto", url)]).toEqual([url, true]);
    expect(usesPolling("auto", "https://app.example.com")).toBe(false);
    expect(usesPolling("polling", "https://app.example.com")).toBe(true);
    expect(usesPolling("webhook", "http://localhost")).toBe(false);
  });
});

describe("UpdatePoller", () => {
  it("delivers each message once, in order, and says how far it is", async () => {
    const t = setup([[5, 6], [], [9]]);
    await t.poller.takeOver(bot);
    await settle();
    expect(t.events).toEqual(["deleteWebhook"]);
    expect(t.delivered).toEqual([5, 6, 9]);
    expect(t.calls).toEqual([undefined, 7, 7, 10]);
  });

  it("waits longer after each failure, and goes on", async () => {
    const t = setup([new Error("timed out"), new Error("timed out"), [1], new Error("x"), new Error("Telegram API error (getUpdates): Conflict: other getUpdates request")]);
    await t.poller.takeOver(bot);
    await settle();
    expect(t.waits).toEqual([1000, 2000, 1000, 60_000]);
    expect(t.delivered).toEqual([1]);
  });

  it("stops for a revoked token, or a bot disconnected here", async () => {
    const revoked = setup([new Error("Telegram API error (getUpdates): Unauthorized"), [1]]);
    await revoked.poller.takeOver(bot);
    const gone = setup([[1, 2], [3]], { status: 404 });
    await gone.poller.takeOver(bot);
    await settle();
    expect([revoked.calls.length, revoked.delivered, gone.delivered]).toEqual([1, [], [1]]);
  });

  it("delivers nothing more once stopped", async () => {
    let arrive = (_ids: number[]) => {};
    const t = setup([new Promise((done) => { arrive = done; })]);
    await t.poller.takeOver(bot);
    t.poller.stop("42");
    arrive([1]);
    await settle();
    expect(t.delivered).toEqual([]);
  });

  it("at startup leaves alone a bot that is served from elsewhere", async () => {
    const other = setup([[1]], { webhook: "https://app.example.com/hook" });
    const own = setup([[1]]);
    await other.poller.resume([bot]);
    await own.poller.resume([bot]);
    await settle();
    expect([other.calls.length, own.delivered, own.events]).toEqual([0, [1], []]);
  });
});
