// The plugin's routes and notify handler against a real Postgres and a fake
// Slack API: which chat gets a message, and which thread gets the answer.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { PluginContext } from "@vonzio/plugin-api";
import { slackMigrations } from "../db/migrations.js";
import { buildSlackNotifyHandler } from "../notify-handler.js";
import { buildSlackPresenceProvider } from "../presence-provider.js";
import { SlackService } from "../services/slack-service.js";
import { slackEventsRoutes, type SlackEventsRoutesOptions } from "./events.js";

const url = process.env.TEST_DATABASE_URL;
const TEAM = "T1";
const DM = "D1";

describe.skipIf(!url)("Slack chat, end to end", () => {
  const schemaName = `slack_test_${process.pid}`;
  let pool: pg.Pool;
  let db: NodePgDatabase<Record<string, never>>;
  let server: FastifyInstance;
  let events: EventEmitter;
  let notify: ReturnType<typeof buildSlackNotifyHandler>;
  let presence: ReturnType<typeof buildSlackPresenceProvider>;
  let ts: number;
  let posted: Array<{ channel: string; thread_ts?: string; text: string; ts: string }>;
  /** In order: saved in the chat, shown in the web page, given to the agent. */
  let steps: Array<[string, string, string]>;
  let pageBroken: boolean;
  let submitted: Array<{ session_id: string; prompt: string; profile_id: string }>;
  /** What the server knows; an expired chat comes back, a deleted one doesn't. */
  let chats: Map<string, { session_id: string; user_id: string; profile_id: string; status: string }>;

  beforeAll(async () => {
    const admin = new pg.Client(url);
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schemaName}` });
    db = drizzle(pool) as unknown as NodePgDatabase<Record<string, never>>;
    for (const m of slackMigrations) await db.execute(sql.raw(m.up as string));
  });
  afterAll(async () => {
    await server?.close();
    await pool.query(`DROP SCHEMA ${schemaName} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await server?.close();
    await pool.query("TRUNCATE slack_thread_mappings, slack_notices");
    ts = 1000;
    posted = [];
    submitted = [];
    steps = [];
    pageBroken = false;
    chats = new Map();
    events = new EventEmitter();
    const http = {
      fetch: async (target: string, init: { body: string }) => {
        const method = target.split("/").pop();
        const body = JSON.parse(init.body);
        const reply: Record<string, unknown> = { ok: true };
        if (method === "conversations.open") reply.channel = { id: DM };
        if (method === "chat.postMessage") {
          reply.ts = `${++ts}.0`;
          posted.push({ ...body, ts: reply.ts });
        }
        return { ok: true, json: async () => reply };
      },
    };
    const integration = (user: string) => ({
      id: `int_${user}`, user_id: user, type: "slack",
      config: { team_id: TEAM, bot_token: "t", bot_user_id: "B", authed_user_id: `U_${user}` },
    });
    const integrations = {
      get: async (id: string) => integration(id.slice(4)),
      listByType: async () => [integration("amen"), integration("other")],
      getByUserAndType: async (user: string) => integration(user),
    };
    const ctx = { http, core: { db, integrations }, log: { warn: () => {} } } as unknown as PluginContext;
    notify = buildSlackNotifyHandler(ctx);
    presence = buildSlackPresenceProvider(ctx);
    const profile = { id: "p1", slug: "default", name: "Default", is_default: true };
    server = Fastify();
    await server.register(slackEventsRoutes, {
      config: { BETTER_AUTH_URL: "https://app.example" },
      db,
      integrationService: integrations,
      slackService: new SlackService(http as never),
      taskService: { submit: async (t: { session_id: string; prompt: string; profile_id: string }) => { submitted.push(t); steps.push(["agent", t.session_id, t.prompt]); return { task_id: randomUUID() }; } },
      profileService: { list: async () => [profile], getResolved: async () => profile },
      sessionRegistry: {
        register: async (session_id: string, user_id: string, profile_id: string) => { chats.set(session_id, { session_id, user_id, profile_id, status: "active" }); },
        extendExpiry: () => {}, setStatus: () => {},
        resurrect: async (id: string, user: string) => (chats.get(id)?.user_id === user ? chats.get(id) : null),
      },
      workspaceService: { get: (id: string) => chats.get(id) ?? null, update: async () => {} },
      orchestrator: { wakeWorkspaceContainer: async () => null },
      eventLog: { append: (id: string, type: string, data: { text: string }) => { steps.push([`saved ${type}`, id, data.text]); } },
      connectionManager: {
        sendToSession: (id: string, m: { type: string; text: string }) => {
          if (pageBroken) throw new Error("socket closed");
          steps.push([`shown ${m.type}`, id, m.text]);
        },
      },
      imageRewriterService: { forSession: async () => null },
      sessionEvents: events,
      runForPrincipal: (_p: unknown, fn: () => Promise<unknown>) => fn(),
    } as unknown as SlackEventsRoutesOptions);
  });

  const chat = (session_id: string, user_id = "amen", profile_id = "p-of-chat") => chats.set(session_id, { session_id, user_id, profile_id, status: "active" });
  const notice = async (sessionId: string | undefined, text = "Report ready") => {
    expect(await notify({ recipient: "int_amen", text, metadata: { userId: "amen", sessionId } } as never)).toEqual({ ok: true });
    return posted.at(-1)!.ts;
  };
  const say = async (text: string, thread_ts?: string, user = "amen") => {
    const before = submitted.length;
    await server.inject({
      method: "POST", url: "/api/slack/events", headers: { "content-type": "application/json" },
      payload: { type: "event_callback", team_id: TEAM, event: { type: "message", user: `U_${user}`, channel: DM, text, ts: `${++ts}.0`, thread_ts } },
    });
    await vi.waitFor(() => expect(submitted.length).toBe(before + 1));
    return submitted.at(-1)!;
  };
  const answer = async (sessionId: string, text: string) => {
    const before = posted.length;
    events.emit("task:done", "t", sessionId, { text });
    await vi.waitFor(() => expect(posted.length).toBe(before + 1));
    return posted.at(-1)!;
  };

  it("continues the chat that sent the notification, with its agent, in the same thread", async () => {
    chat("dash");
    const sent = await notice("dash");
    expect(await say("Send it to me", sent)).toMatchObject({ session_id: "dash", prompt: "Send it to me", profile_id: "p-of-chat" });
    expect(await answer("dash", "Here it is")).toMatchObject({ channel: DM, thread_ts: sent });
    expect(await say("Thanks", sent)).toMatchObject({ session_id: "dash" });
  });

  it("leaves the formatting of answers and notifications to Slack", async () => {
    chat("dash");
    const table = "| a | b |\n|---|---|\n| 1 | 2 |";
    const sent = await notice("dash", table);
    expect(posted.at(-1)).toMatchObject({ blocks: [{ type: "markdown", text: table }], unfurl_links: false });
    await say("Again", sent);
    events.emit("task:tool_call", "t", "dash", "Bash", {});
    expect(await answer("dash", table)).toMatchObject({ thread_ts: sent, blocks: [{ type: "markdown", text: expect.stringContaining(table) }], unfurl_links: false });
  });

  it("posts what a stopped agent wrote, then why it was stopped", async () => {
    chat("dash");
    const sent = await notice("dash");
    await say("Build it", sent);
    const before = posted.length;
    events.emit("task:token", "t", "dash", "Half of it is done.");
    events.emit("task:failed", "t", "dash", "Stopped after 30 minutes without activity.", { reason: "inactive", seconds: 1800 });
    await vi.waitFor(() => expect(posted.length).toBe(before + 2));
    expect(JSON.stringify(posted.at(-2))).toContain("Half of it is done.");
    expect(posted.at(-1)).toMatchObject({ thread_ts: sent, text: ":warning: Stopped after 30 minutes without activity. Reply “continue” to go on." });
  });

  it("doesn't post a dashboard chat's answers in Slack because of a notification", async () => {
    chat("dash");
    await notice("dash");
    expect(await presence.hasSession("dash")).toBe(false);
    const before = posted.length;
    events.emit("task:done", "t", "dash", { text: "Only in the dashboard" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(posted.length).toBe(before);
  });

  it("answers in the thread the user wrote in last", async () => {
    const own = await say("Watch the build");
    const thread = `${ts}.0`;
    const sent = await notice(own.session_id, "The build failed");
    expect((await say("Why?", sent)).session_id).toBe(own.session_id);
    expect((await answer(own.session_id, "A test")).thread_ts).toBe(sent);
    expect((await say("Fix it", thread)).session_id).toBe(own.session_id);
    expect((await answer(own.session_id, "Done")).thread_ts).toBe(thread);
  });

  it("starts a new chat when there is none to continue", async () => {
    chat("dash");
    const sent = await notice("dash");
    // Not an answer in its thread.
    expect((await say("Something else")).session_id).not.toBe("dash");
    // Somebody else's.
    expect((await say("Hi", sent, "other")).session_id).not.toBe("dash");
    // Not sent by a chat.
    const plain = await notice(undefined, "Test notification");
    expect((await say("Hi", plain)).session_id).not.toBe("dash");
  });

  it("starts a new chat in the thread of a deleted one", async () => {
    chat("dash");
    const sent = await notice("dash");
    await say("One", sent);
    chats.delete("dash");
    const next = await say("Two", sent);
    expect(next.session_id).not.toBe("dash");
    expect((await say("Three", sent)).session_id).toBe(next.session_id);
  });

  it("shows the question in the open web chat, once, before the agent gets it", async () => {
    chat("dash");
    const sent = await notice("dash");
    await say("Send it to me", sent);
    expect(steps).toEqual([
      ["saved user_message", "dash", "Send it to me"],
      ["shown user_message", "dash", "Send it to me"],
      ["agent", "dash", "Send it to me"],
    ]);
  });

  it("shows the option chosen with a button", async () => {
    chat("dash");
    const sent = await notice("dash");
    await say("Go", sent);
    steps = [];
    await server.inject({
      method: "POST", url: "/api/slack/interactions", headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: `payload=${encodeURIComponent(JSON.stringify({
        type: "block_actions", team: { id: TEAM }, channel: { id: DM }, user: { id: "U_amen" }, message: { ts: "5.0", thread_ts: sent },
        actions: [{ action_id: "ask_user_0", value: "Blue" }],
      }))}`,
    });
    await vi.waitFor(() => expect(steps.map((s) => s[0])).toEqual(["saved user_message", "shown user_message", "agent"]));
    expect(steps[1]).toEqual(["shown user_message", "dash", "Blue"]);
  });

  it("still answers when the web page's connection is broken", async () => {
    chat("dash");
    const sent = await notice("dash");
    pageBroken = true;
    expect((await say("Send it to me", sent)).session_id).toBe("dash");
  });
});
