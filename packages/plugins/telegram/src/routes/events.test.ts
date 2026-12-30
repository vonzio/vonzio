// The whole plugin route file against a real Postgres and a fake Bot API: what
// a user sees in Telegram, and which chat gets their message.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { encodeThreadDismiss } from "@vonzio/shared";
import { telegramMigrations } from "../db/migrations.js";
import { recordSent } from "../services/sent-messages.js";
import { TelegramService } from "../services/telegram-service.js";
import { telegramEventsRoutes, type TelegramEventsRoutesOptions } from "./events.js";

const url = process.env.TEST_DATABASE_URL;
const BOT = "42";
const CHAT = 7;

describe.skipIf(!url)("Telegram chat, end to end", () => {
  const schemaName = `tg_test_${process.pid}`;
  let pool: pg.Pool;
  let db: NodePgDatabase<Record<string, never>>;
  let server: FastifyInstance;
  let events: EventEmitter;
  let updateId = Date.now();
  let messageId: number;
  let messages: Map<number, { text: string; keyboard?: unknown }>;
  let sent: string[];
  let hosts: Set<string>;
  let submitted: Array<{ task_id: string; session_id: string; prompt: string }>;
  let submitError: Error | null;
  let dashboards: Set<string>;
  let downloadMs = 0;
  let failDelete = false;
  let slowSend = 0;
  /** Which bot, by its token, sent what. */
  let sentBy: string[][] = [];
  let submitGate: Promise<void> | null = null;
  /** The rows of the shared bot; null for a bot of one's own. */
  let rows: Array<typeof integration> | null = null;
  let integration: { id: string; user_id: string; type: string; updated_at?: string; config: Record<string, unknown> };
  /** Sessions the server forgot, as it does a day after they start. */
  let expired: Map<string, { user_id: string; profile_id: string; name: string; status: string }>;
  let sessions: Map<string, { user_id: string; profile_id: string; name: string; status: string }>;

  beforeAll(async () => {
    const admin = new pg.Client(url);
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schemaName}` });
    db = drizzle(pool) as unknown as NodePgDatabase<Record<string, never>>;
    for (const m of telegramMigrations) await db.execute(sql.raw(m.up as string));
  });
  afterAll(async () => {
    await server?.close();
    await pool.query(`DROP SCHEMA ${schemaName} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await server?.close();
    await pool.query("TRUNCATE telegram_active_sessions, telegram_sessions, telegram_playbook_threads, telegram_sent_messages");
    messageId = Date.now() % 1e9;
    messages = new Map();
    sent = [];
    hosts = new Set();
    submitted = [];
    submitError = null;
    dashboards = new Set();
    rows = null;
    failDelete = false;
    slowSend = 0;
    sentBy = [];
    sessions = new Map();
    expired = new Map();
    events = new EventEmitter();

    const http = {
      fetch: async (target: string, init: { body: string }) => {
        const u = new URL(target);
        if (u.pathname.startsWith("/file/")) {
          await new Promise((r) => setTimeout(r, downloadMs));
          return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
        }
        hosts.add(u.host);
        const method = u.pathname.split("/").pop()!;
        const body = JSON.parse(init.body);
        let result: unknown = true;
        if (method === "sendMessage") {
          if (slowSend) await new Promise((r) => setTimeout(r, slowSend));
          messages.set(++messageId, { text: body.text, keyboard: body.reply_markup });
          sent.push(body.text);
          sentBy.push([/bot([^/]+)/.exec(u.pathname)![1], body.text]);
          result = { message_id: messageId };
        } else if (method === "editMessageText") messages.set(body.message_id, { text: body.text });
        else if (method === "getFile") result = { file_id: "f", file_path: "p.jpg", file_size: 3 };
        else if (method === "deleteMessage") messages.delete(body.message_id);
        return { ok: true, json: async () => ({ ok: true, result }) };
      },
    };
    integration = {
      id: "int_1", user_id: "amen", type: "telegram",
      config: { bot_token: "t", bot_user_id: BOT, webhook_secret: "s", owner_tg_user_id: String(CHAT) },
    };
    const profile = { id: "p1", slug: "default", name: "Default", is_default: true };
    server = Fastify();
    await server.register(telegramEventsRoutes, {
      config: { BETTER_AUTH_URL: "https://app.example" },
      db,
      integrationService: {
        findByTypeAndExternalId: async () => structuredClone(integration),
        listByTypeAndExternalId: async (_t: string, bot: string) => structuredClone(rows ?? [integration]).filter((x) => x.config.bot_user_id === bot),
        listByUserAndType: async (user: string) => structuredClone(rows ? rows.filter((x) => x.user_id === user) : [integration]),
        get: async (id: string) => structuredClone(rows ? rows.find((x) => x.id === id) ?? null : integration),
        update: async (id: string, u: object) => Object.assign(rows ? rows.find((x) => x.id === id)! : integration, u),
        delete: async (id: string) => { if (failDelete) throw new Error("offline"); rows = rows!.filter((x) => x.id !== id); },
      },
      telegramService: new TelegramService(http as never),
      taskService: {
        submit: async (t: { session_id: string; prompt: string }) => {
          if (submitError) throw submitError;
          if (submitGate) await submitGate;
          const task = { task_id: randomUUID(), session_id: t.session_id, prompt: t.prompt };
          submitted.push(task);
          return task;
        },
      },
      profileService: { list: async () => [profile, { id: "p2", slug: "coder", name: "Coder" }], get: async () => profile, getResolved: async () => profile },
      sessionRegistry: {
        register: async (id: string, user_id: string, profile_id: string) => { sessions.set(id, { user_id, profile_id, name: "", status: "active" }); },
        getConnectedSessionIds: () => dashboards,
        extendExpiry: () => {}, setStatus: () => {},
        resurrect: async (id: string, user_id: string) => {
          const s = sessions.get(id) ?? expired.get(id);
          if (s?.user_id !== user_id) return null;
          sessions.set(id, s);
          return s;
        },
      },
      workspaceService: {
        get: (id: string) => sessions.get(id) ?? null,
        update: async (id: string, u: object) => { Object.assign(sessions.get(id)!, u); },
      },
      orchestrator: { wakeWorkspaceContainer: async () => null },
      eventLog: { append: () => {}, read: () => [] },
      connectionManager: { sendToSession: () => {} },
      imageRewriterService: { forSession: async () => null },
      platformBotService: { getMetadata: () => (rows ? { botUserId: BOT, botUsername: "VonzioBot" } : null), getToken: () => (rows ? "t" : null), getWebhookSecret: () => (rows ? "s" : null) },
      modelListService: {},
      sessionEvents: events,
      runForPrincipal: (_p: unknown, fn: () => Promise<unknown>) => fn(),
    } as unknown as TelegramEventsRoutesOptions);
  });

  async function post(update: object) {
    const res = await server.inject({
      method: "POST", url: `/api/telegram/webhook/${BOT}`,
      headers: { "x-telegram-bot-api-secret-token": "s" },
      payload: { update_id: ++updateId, ...update },
    });
    expect(res.statusCode).toBe(200);
  }
  const from = { id: CHAT };
  const chat = { id: CHAT, type: "private" };
  const say = (text: string, extra: object = {}) =>
    post({ message: { message_id: ++messageId, from, chat, date: 0, text, ...extra } });
  const replyTo = (id: number, text: string) =>
    say(text, { reply_to_message: { message_id: id, chat, date: 0, from: { id: 42, is_bot: true }, text: messages.get(id)?.text ?? "old message" } });
  const nextTask = async () => {
    const n = submitted.length;
    return async () => {
      await vi.waitFor(() => expect(submitted.length).toBe(n + 1), { timeout: 3000 });
      // The live answer is attached right after the submit.
      await new Promise((r) => setTimeout(r, 20));
      return submitted[n];
    };
  };
  async function turn(run: () => Promise<unknown>) {
    const wait = await nextTask();
    await run();
    return wait();
  }
  const texts = () => [...messages.values()].map((m) => m.text);
  const idOf = (text: string) => [...messages].find(([, m]) => m.text === text)![0];
  const done = async (task: { task_id: string; session_id: string }, text: string) => {
    events.emit("task:done", task.task_id, task.session_id, { text });
    await vi.waitFor(() => expect(texts()).toContain(text), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 30));
  };
  const dashboardChat = (id: string, user_id = "amen") => sessions.set(id, { user_id, profile_id: "p1", name: `Chat ${id}`, status: "active" });
  const notice = async (session: string, id: number, minutesAgo = 0) => {
    messages.set(id, { text: `Notice from ${session}` });
    await recordSent(db, { bot_user_id: BOT, chat_id: String(CHAT) }, session, "notice", [id]);
    await pool.query("UPDATE telegram_sent_messages SET sent_at = $1 WHERE message_id = $2", [new Date(Date.now() - minutesAgo * 60_000).toISOString(), String(id)]);
  };
  const quietSince = async (minutes: number) => {
    const at = new Date(Date.now() - minutes * 60_000).toISOString();
    await pool.query("UPDATE telegram_active_sessions SET last_used_at = $1", [at]);
    await pool.query("UPDATE telegram_sent_messages SET sent_at = $1 WHERE kind <> 'notice'", [at]);
  };

  it("posts the answer and nothing else, and calls nobody but Telegram", async () => {
    const task = await turn(() => say("/new hello"));
    expect(texts()).toHaveLength(1);
    await done(task, "Hi Amen");
    expect(texts()).toEqual([expect.stringContaining("New session"), "Hi Amen"]);
    expect([...hosts]).toEqual(["api.telegram.org"]);
  });

  it("starts a chat with the first message, no command needed, and goes on in it", async () => {
    const task = await turn(() => say("hi"));
    expect(task.prompt).toBe("hi");
    await done(task, "Hello");
    expect((await turn(() => say("and?"))).session_id).toBe(task.session_id);
    await say("/end");
    await vi.waitFor(() => expect(texts().at(-1)).toMatch(/^Session ended/));
    expect((await turn(() => say("something else"))).session_id).not.toBe(task.session_id);
  });

  it("puts messages sent at the same moment in one chat", async () => {
    await Promise.all([say("one"), say("two"), say("three")]);
    await vi.waitFor(() => expect(submitted.length).toBe(3), { timeout: 3000 });
    expect(new Set(submitted.map((t) => t.session_id)).size).toBe(1);
    expect(sessions.size).toBe(1);
  });

  it("keeps the order of a photo, a command and what follows them", async () => {
    downloadMs = 60;
    const photo = { photo: [{ file_id: "f", file_unique_id: "f", width: 1, height: 1, file_size: 3 }] };
    // The text is there at once, the photo has to be fetched first.
    await say("", { text: undefined, caption: "@coder look", ...photo });
    await say("what is it?");
    await vi.waitFor(() => expect(submitted.length).toBe(2), { timeout: 3000 });
    expect(submitted.map((t) => t.prompt)).toEqual(["look", "what is it?"]);
    expect([...sessions.values()].map((s) => s.profile_id)).toEqual(["p2"]);
    const first = submitted[0].session_id;
    await say("/end");
    await say("new subject");
    await vi.waitFor(() => expect(submitted.length).toBe(3), { timeout: 3000 });
    expect(submitted[2].session_id).not.toBe(first);
    expect((await turn(() => say("go on"))).session_id).toBe(submitted[2].session_id);
  });

  it("opens one chat for an agent tapped in the list and the message right after", async () => {
    await post({ callback_query: { id: "c", from, message: { message_id: 800, chat, date: 0, text: "Agents" }, data: "agentnew:p2" } });
    await say("hello");
    await vi.waitFor(() => expect(submitted.length).toBe(1), { timeout: 3000 });
    expect([...sessions.values()].map((s) => s.profile_id)).toEqual(["p2"]);
  });

  it("picks an agent named in the first message, and keeps an @name that is none", async () => {
    const coder = await turn(() => say("@coder fix it"));
    expect([coder.prompt, sessions.get(coder.session_id)!.profile_id]).toEqual(["fix it", "p2"]);
    await say("/end");
    await vi.waitFor(() => expect(texts().at(-1)).toMatch(/^Session ended/));
    const other = await turn(() => say("@john wrote to me"));
    expect([other.prompt, sessions.get(other.session_id)!.profile_id]).toEqual(["@john wrote to me", "p1"]);
  });

  it("passes on what a first message quotes", async () => {
    messages.set(900, { text: "An old notice" });
    expect((await turn(() => replyTo(900, "what is this?"))).prompt).toBe('[The user is replying to your message: "An old notice"]\n\nwhat is this?');
  });

  it("starts nothing for a file it can't take", async () => {
    await say("", { text: undefined, document: { file_id: "f", file_name: "a.zip", mime_type: "application/zip", file_size: 10 } });
    await vi.waitFor(() => expect(texts().at(-1)).toMatch(/^Skipped/));
    await new Promise((r) => setTimeout(r, 50));
    expect([submitted.length, sessions.size]).toEqual([0, 0]);
  });

  describe("on the shared bot, from another vonzio account", () => {
    const shared = (user_id: string, extra: object) => ({
      id: `int_${user_id}`, user_id, type: "telegram", updated_at: "1",
      config: { bot_token: "", bot_user_id: BOT, webhook_secret: "s", is_platform_owned: true, ...extra },
    });
    /** The last question asked; tapping it again finds it, though it was edited. */
    let question: [number, { text: string; keyboard?: unknown }];
    const press = async (text: string) => {
      question = [...messages].reverse().find(([, x]) => x.keyboard) ?? question;
      const [id, m] = question;
      const button = (m.keyboard as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }).inline_keyboard.flat().find((b) => b.text === text)!;
      await post({ callback_query: { id: "c", from, message: { message_id: id, chat, date: 0, text: m.text }, data: button.callback_data } });
    };
    beforeEach(() => { rows = [shared("amen", { owner_tg_user_id: String(CHAT) }), shared("new", { link_code: "AB12CD34" }), shared("third", { link_code: "FFFF0000" })]; });
    const owners = () => rows!.map((r) => [r.user_id, r.config.owner_tg_user_id]);

    it("asks, then moves the chat, and leaves nothing of the old account in it", async () => {
      const old = await turn(() => say("hi"));
      await done(old, "Hello from the old account");
      await say("/start AB12CD34");
      await vi.waitFor(() => expect(sent.at(-1)).toMatch(/linked to another vonzio account/));
      expect(owners()[0]).toEqual(["amen", String(CHAT)]);
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      expect(owners()).toEqual([["new", String(CHAT)], ["third", undefined]]);
      // The old account's agent answers late, or in the dashboard.
      events.emit("task:done", "late", old.session_id, { text: "Late answer" });
      const next = await turn(() => say("and now?"));
      expect(next.session_id).not.toBe(old.session_id);
      expect(sessions.get(next.session_id)!.user_id).toBe("new");
      expect(texts()).not.toContain("Late answer");
      expect((await pool.query("SELECT DISTINCT user_id FROM telegram_sessions")).rows).toEqual([{ user_id: "new" }]);
    });

    it("changes nothing when they keep it, or the code was used meanwhile", async () => {
      await say("/start AB12CD34");
      await vi.waitFor(() => expect(sent.at(-1)).toMatch(/linked to another/));
      await press("Keep the current one");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Nothing changed"))).toBe(true));
      await say("/start AB12CD34");
      await vi.waitFor(() => expect(sent.length).toBe(2));
      rows![1].config = { ...rows![1].config, link_code: undefined, owner_tg_user_id: "99" };
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("That link is no longer valid"))).toBe(true));
      expect(owners()).toEqual([["amen", String(CHAT)], ["new", "99"], ["third", undefined]]);
    });

    const offered = async (code: string) => {
      const n = sent.length;
      await say(`/start ${code}`);
      await vi.waitFor(() => expect(sent.length).toBe(n + 1));
    };

    it("stops an answer being written for the old account", async () => {
      const old = await turn(() => say("tell me a long story"));
      events.emit("task:token", old.task_id, old.session_id, "Once upon");
      await vi.waitFor(() => expect(texts()).toContain("Once upon"), { timeout: 4000 });
      await offered("AB12CD34");
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      events.emit("task:token", old.task_id, old.session_id, " a time, a secret");
      events.emit("task:done", old.task_id, old.session_id, { text: "Once upon a time, a secret" });
      await new Promise((r) => setTimeout(r, 1500));
      expect(texts().join()).not.toContain("secret");
    });

    it("posts nothing of the old account that was still starting, or fails later", async () => {
      let fail = (_e: Error) => {};
      submitGate = new Promise((_, no) => { fail = no; });
      await say("a slow one");
      await vi.waitFor(() => expect(sessions.size).toBe(1));
      submitGate = null;
      // Its turn holds the queue until it is submitted, so go on in it first.
      fail(new Error("the old account's key was refused"));
      await vi.waitFor(() => expect(texts().at(-1)).toMatch(/^⚠️/));
      submitGate = new Promise((_, no) => { fail = no; });
      await say("again");
      await new Promise((r) => setTimeout(r, 50));
      await offered("AB12CD34");
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      const n = sent.length;
      fail(new Error("the old account's key was refused"));
      await new Promise((r) => setTimeout(r, 200));
      expect(sent.length).toBe(n);
      submitGate = null;
    });

    it("never opens the old account's session, even if its row came back", async () => {
      await offered("AB12CD34");
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      dashboardChat("theirs", "amen");
      await pool.query("INSERT INTO telegram_active_sessions (bot_user_id, chat_id, tg_user_id, session_id, profile_id, user_id, last_used_at) VALUES ($1,$2,$2,'theirs','p1','amen',$3)", [BOT, String(CHAT), new Date().toISOString()]);
      expect((await turn(() => say("hello"))).session_id).not.toBe("theirs");
    });

    it.each([false, true])("doesn't ask the old account's question after the switch (own bot too: %s)", async (ownBot) => {
      if (ownBot) rows!.push({ id: "own", user_id: "amen", type: "telegram", updated_at: "1", config: { bot_token: "own", bot_user_id: "77", webhook_secret: "x", owner_tg_user_id: String(CHAT) } });
      const old = await turn(() => say("ask me"));
      await offered("AB12CD34");
      slowSend = 150;
      events.emit("task:token", old.task_id, old.session_id, "Let me ask.");
      events.emit("task:ask_user", old.task_id, old.session_id, { questions: [{ question: "The secret one?", options: [{ label: "Red" }] }] });
      await new Promise((r) => setTimeout(r, 30));
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      await new Promise((r) => setTimeout(r, 600));
      expect(sentBy.filter(([, text]) => text === "The secret one?")).toEqual(ownBot ? [["own", "The secret one?"]] : []);
    });

    it("says it once when a link is tapped twice", async () => {
      rows = rows!.slice(1);
      await Promise.all([say("/start AB12CD34"), say("/start AB12CD34")]);
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
      await new Promise((r) => setTimeout(r, 100));
      expect(sent.filter((t) => t.startsWith("Linked."))).toHaveLength(1);
      expect(sent.join()).not.toMatch(/another/);
    });

    it("links one account when two links are opened at once", async () => {
      rows = rows!.slice(1);
      await Promise.all([say("/start AB12CD34"), say("/start FFFF0000")]);
      await vi.waitFor(() => expect(sent.length).toBe(2));
      expect(rows!.filter((r) => r.config.owner_tg_user_id).length).toBe(1);
      expect(sent.join()).toMatch(/linked to another/);
    });

    it("gives what is written right after Switch to the new account", async () => {
      await offered("AB12CD34");
      await Promise.all([press("Switch"), say("for the new one")]);
      await vi.waitFor(() => expect(submitted.length).toBe(1), { timeout: 3000 });
      expect(sessions.get(submitted[0].session_id)!.user_id).toBe("new");
    });

    it("moves once when two such questions, or one twice, are answered together", async () => {
      await offered("AB12CD34");
      const first = press("Switch");
      const again = press("Switch");
      await post({ callback_query: { id: "c", from, message: { message_id: messageId, chat, date: 0, text: "" }, data: "switch:FFFF0000" } });
      await Promise.all([first, again]);
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("Switched."))).toBe(true));
      await new Promise((r) => setTimeout(r, 100));
      expect(rows!.filter((r) => r.config.owner_tg_user_id).length).toBe(1);
      await press("Switch");
      await new Promise((r) => setTimeout(r, 50));
      expect(texts().some((t) => t.startsWith("That link"))).toBe(false);
    });

    it("undoes the switch when the old link can't be removed", async () => {
      const mine = await turn(() => say("mine"));
      failDelete = true;
      await offered("AB12CD34");
      await press("Switch");
      await vi.waitFor(() => expect(texts().some((t) => t.startsWith("The switch didn't work"))).toBe(true));
      expect(owners()).toEqual([["amen", String(CHAT)], ["new", undefined], ["third", undefined]]);
      expect(rows![1].config.link_code).toBe("AB12CD34");
      // What was open stays open, and its answer still comes.
      await done(mine, "Still here");
      expect((await turn(() => say("go on"))).session_id).toBe(mine.session_id);
    });

    it("offers nothing for a code nobody waits for", async () => {
      await say("/start 00000000");
      await vi.waitFor(() => expect(sent.at(-1)).toMatch(/Vonzio agent bot/));
      expect(owners()[0]).toEqual(["amen", String(CHAT)]);
    });
  });

  it("never tells its pairing code, which still pairs", async () => {
    integration.config = { bot_token: "t", bot_user_id: BOT, webhook_secret: "s", link_code: "AB12CD34" };
    for (const text of ["/start", "hi", "/link", "/start WRONG", "/new hi"]) {
      const n = sent.length;
      await say(text);
      await vi.waitFor(() => expect(sent.length).toBe(n + 1));
    }
    expect(sent.join()).not.toContain("AB12CD34");
    expect([submitted.length, integration.config.owner_tg_user_id]).toEqual([0, undefined]);
    await say("/start AB12CD34");
    await vi.waitFor(() => expect(integration.config.owner_tg_user_id).toBe(String(CHAT)));
    expect((await turn(() => say("hi"))).prompt).toBe("hi");
  });

  it("continues the chat of the message a reply quotes, and passes the quote on", async () => {
    const a = await turn(() => say("/new first"));
    await done(a, "Answer A");
    const b = await turn(() => say("/new second"));
    await done(b, "Answer B");
    const reply = await turn(() => replyTo(idOf("Answer A"), "fix this"));
    expect(reply.session_id).toBe(a.session_id);
    expect(reply.prompt).toBe('[The user is replying to your message: "Answer A"]\n\nfix this');
    // The chat they moved to is now the active one.
    await done(reply, "Fixed");
    expect((await turn(() => say("thanks"))).session_id).toBe(a.session_id);
  });

  it("sends a plain answer to the chat behind a notice, when the active chat went quiet", async () => {
    const old = await turn(() => say("/new weeks ago"));
    await done(old, "Old answer");
    await quietSince(60 * 24 * 80);
    dashboardChat("dash");
    await notice("dash", 500);
    const task = await turn(() => say("Thanks"));
    expect(task.session_id).toBe("dash");
    expect(texts().some((t) => t.startsWith("Continuing “Chat dash”"))).toBe(true);
    await done(task, "You're welcome");
  });

  it("does the same with no active chat", async () => {
    dashboardChat("dash");
    await notice("dash", 500);
    expect((await turn(() => say("Thanks"))).session_id).toBe("dash");
  });

  it("does not take over a conversation under way, but a reply still reaches the notice's chat", async () => {
    const mine = await turn(() => say("/new working on something"));
    await done(mine, "Sure");
    dashboardChat("dash");
    await notice("dash", 500);
    expect((await turn(() => say("go on"))).session_id).toBe(mine.session_id);
    expect((await turn(() => replyTo(500, "Thanks"))).session_id).toBe("dash");
  });

  it("brings back a chat that expired, for a reply and for a notice", async () => {
    const old = await turn(() => say("/new two days ago"));
    await done(old, "Old answer");
    const mine = await turn(() => say("/new now"));
    await done(mine, "New answer");
    expired.set(old.session_id, sessions.get(old.session_id)!);
    sessions.delete(old.session_id);
    expect((await turn(() => replyTo(idOf("Old answer"), "and?"))).session_id).toBe(old.session_id);
    await quietSince(600);
    expired.set("dash", { user_id: "amen", profile_id: "p1", name: "Dash", status: "expired" });
    await notice("dash", 500);
    expect((await turn(() => say("Thanks"))).session_id).toBe("dash");
  });

  it("stays in the chat the user chose to keep", async () => {
    const mine = await turn(() => say("/new mine"));
    await done(mine, "Yes");
    await quietSince(600);
    dashboardChat("dash");
    await notice("dash", 499);
    await notice("dash", 500);
    await pool.query("INSERT INTO telegram_playbook_threads (bot_user_id, chat_id, message_id, session_id, sent_at) VALUES ($1,$2,'500','dash',$3)", [BOT, String(CHAT), new Date().toISOString()]);
    await post({ callback_query: { id: "c", from, message: { message_id: 500, chat, date: 0, text: "Notice" }, data: encodeThreadDismiss("dash") } });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("FYI noted"))).toBe(true));
    expect((await turn(() => say("go on"))).session_id).toBe(mine.session_id);
  });

  it("never opens another user's chat, or one that was deleted", async () => {
    const mine = await turn(() => say("/new mine"));
    await done(mine, "Yes");
    dashboardChat("theirs", "someone-else");
    await notice("theirs", 500);
    await notice("deleted", 501);
    expect((await turn(() => replyTo(500, "hi"))).session_id).toBe(mine.session_id);
    expect((await turn(() => replyTo(501, "hi"))).session_id).toBe(mine.session_id);
    expect(texts().filter((t) => t.includes("no longer exists")).length).toBe(2);
  });

  it("answers in Telegram a turn started there, even with the dashboard open; not the others", async () => {
    const task = await turn(() => say("/new hello"));
    dashboards.add(task.session_id);
    await done(task, "Here");
    events.emit("task:done", "from-dashboard", task.session_id, { text: "Only there" });
    await new Promise((r) => setTimeout(r, 50));
    expect(texts()).not.toContain("Only there");
    dashboards.clear();
    await done({ task_id: "from-dashboard-2", session_id: task.session_id }, "Closed tab");
  });

  it("cleans up a cancelled turn, and starts the next one fresh", async () => {
    const task = await turn(() => say("/new hello"));
    events.emit("task:token", task.task_id, task.session_id, "Half");
    await vi.waitFor(() => expect(texts()).toContain("Half"), { timeout: 4000 });
    // In the order the server sends them.
    events.emit("task:cancelling", task.task_id);
    events.emit("task:done", task.task_id, task.session_id, { text: "" });
    events.emit("task:cancelled", task.task_id);
    await vi.waitFor(() => expect(texts()).toContain("Stopped."));
    const next = await turn(() => say("again"));
    await done(next, "Fresh");
    expect(texts().filter((t) => t.includes("Half"))).toEqual(["Half"]);
  });

  it("puts a question under what was written, and keeps its answer in the same chat", async () => {
    const task = await turn(() => say("/new choose"));
    events.emit("task:token", task.task_id, task.session_id, "Let me ask.");
    events.emit("task:tool_use", task.task_id, task.session_id, "AskUserQuestion");
    events.emit("task:ask_user", task.task_id, task.session_id, { questions: [{ question: "Which one?", options: [{ label: "Red" }, { label: "Blue" }] }] });
    await vi.waitFor(() => expect(texts()).toContain("Which one?"));
    expect(texts().slice(-2)).toEqual(["Let me ask.", "Which one?"]);
    events.emit("task:done", task.task_id, task.session_id, { text: "Waiting for you" });
    const answer = await turn(() => post({
      callback_query: { id: "c", from, message: { message_id: idOf("Which one?"), chat, date: 0 }, data: `ask:${task.session_id}:1` },
    }));
    expect(answer).toMatchObject({ session_id: task.session_id, prompt: "Blue" });
    await done(answer, "Blue it is");
    expect(texts()).not.toContain("Waiting for you");
  });

  it("says so when a turn fails or cannot start", async () => {
    const task = await turn(() => say("/new hello"));
    events.emit("task:failed", task.task_id, task.session_id, "The key was refused");
    await vi.waitFor(() => expect(texts()).toContain("⚠️ The key was refused"));
    const long = await turn(() => say("build it"));
    events.emit("task:failed", long.task_id, long.session_id, "Stopped after 30 minutes without activity.", { reason: "inactive", seconds: 1800 });
    await vi.waitFor(() => expect(texts()).toContain("⚠️ Stopped after 30 minutes without activity. Reply “continue” to go on."));
    submitError = new Error("insert into tasks failed");
    await say("again");
    await vi.waitFor(() => expect(texts().at(-1)).toMatch(/^⚠️ Something went wrong/));
  });
});
