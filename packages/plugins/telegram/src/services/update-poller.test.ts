import { describe, expect, it } from "vitest";
import type { TelegramService } from "./telegram-service.js";
import { UpdatePoller, usesPolling, type PolledBot } from "./update-poller.js";

const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
const bot: PolledBot = { botId: "42", token: "t", secret: "s" };

/** Each answer of getUpdates in turn, then it waits for ever. */
function setup(answers: Array<number[] | Error | Promise<number[]>>, opts: { status?: number; webhook?: string | Error } = {}) {
  const calls: Array<number | undefined> = [];
  const delivered: number[] = [];
  const waits: number[] = [];
  const telegram = {
    getWebhookUrl: async () => { const w = opts.webhook ?? ""; if (w instanceof Error) { opts.webhook = "https://app.example.com/hook"; throw w; } return w; },
    getUpdates: async (_token: string, offset?: number) => {
      calls.push(offset);
      const next = answers.shift();
      if (!next) return new Promise(() => {});
      if (next instanceof Error) throw next;
      return (await next).map((update_id) => ({ update_id }));
    },
  } as unknown as TelegramService;
  const poller = new UpdatePoller(telegram, async (_bot, u) => { delivered.push((u as { update_id: number }).update_id); return opts.status ?? 200; }, log, async (ms) => { waits.push(ms); });
  return { poller, calls, delivered, waits };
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
    t.poller.start(bot);
    await settle();
    expect(t.delivered).toEqual([5, 6, 9]);
    expect(t.calls).toEqual([undefined, 7, 7, 10]);
  });

  it("waits longer after each failure, and goes on", async () => {
    const t = setup([new Error("timed out"), new Error("timed out"), [1], new Error("x"), new Error("Telegram API error (getUpdates): Conflict: other getUpdates request")]);
    t.poller.start(bot);
    await settle();
    expect(t.waits).toEqual([1000, 2000, 1000, 10_000]);
    expect(t.delivered).toEqual([1]);
  });

  it("stops for a revoked token, or a bot disconnected here", async () => {
    const revoked = setup([new Error("Telegram API error (getUpdates): Unauthorized"), [1]]);
    revoked.poller.start(bot);
    const gone = setup([[1, 2], [3]], { status: 404 });
    gone.poller.start(bot);
    await settle();
    expect([revoked.calls.length, revoked.delivered, gone.delivered]).toEqual([1, [], [1]]);
  });

  it("delivers nothing more once stopped", async () => {
    let arrive = (_ids: number[]) => {};
    const t = setup([new Promise((done) => { arrive = done; })]);
    t.poller.start(bot);
    t.poller.stop("42");
    arrive([1]);
    await settle();
    expect(t.delivered).toEqual([]);
  });

  it("at startup leaves alone a bot that is served from elsewhere", async () => {
    const other = setup([[1]], { webhook: "https://app.example.com/hook" });
    const own = setup([[1]]);
    other.poller.start(bot, true);
    own.poller.start(bot, true);
    await settle();
    expect([other.calls.length, own.delivered]).toEqual([0, [1]]);
  });

  it("asks again when it couldn't learn whether the bot is served from elsewhere", async () => {
    const t = setup([[1]], { webhook: new Error("offline") });
    t.poller.start(bot, true);
    await settle();
    expect([t.waits, t.calls.length]).toEqual([[1000], 0]);
  });

  it("lets go of the old run only, when the bot was connected again meanwhile", async () => {
    const seen: string[] = [];
    let release = () => {};
    const answers = [[1], [2], [3]];
    const telegram = { getUpdates: async () => { const a = answers.shift(); return a ? a.map((update_id) => ({ update_id })) : new Promise(() => {}); } } as unknown as TelegramService;
    const poller = new UpdatePoller(telegram, async (b, u) => {
      seen.push(`${b.secret}${(u as { update_id: number }).update_id}`);
      if (b.secret !== "old") return 200;
      await new Promise<void>((done) => { release = done; });
      return 404;
    }, log, async () => {});
    poller.start({ ...bot, secret: "old" });
    await settle();
    poller.stop("42");
    poller.start({ ...bot, secret: "new" });
    release();
    await settle();
    expect(seen).toEqual(["old1", "new2", "new3"]);
    poller.stopAll();
  });

  it("hands a message over again when vonzio couldn't take it", async () => {
    const offsets: Array<number | undefined> = [];
    const taken: number[] = [];
    const waits: number[] = [];
    let failing = 2;
    const telegram = { getUpdates: async (_t: string, offset?: number) => {
      offsets.push(offset);
      const left = [5, 6].filter((n) => n >= (offset ?? 0));
      return left.length ? left.map((update_id) => ({ update_id })) : new Promise(() => {});
    } } as unknown as TelegramService;
    const poller = new UpdatePoller(telegram, async (_b, u) => {
      const id = (u as { update_id: number }).update_id;
      if (id === 6 && failing-- > 0) return 500;
      taken.push(id);
      return 200;
    }, log, async (ms) => { waits.push(ms); });
    poller.start(bot);
    await settle();
    expect(waits).toEqual([1000, 2000]);
    expect(taken).toEqual([5, 6]);
    expect(offsets).toEqual([undefined, 6, 6, 7]);
    poller.stopAll();
  });
});
