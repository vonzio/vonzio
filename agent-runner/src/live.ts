import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PLAN_TOOL } from "./ask-user.js";
import { emit } from "./emit.js";
import { withImages, type ContentBlock } from "./images.js";
import { TurnReader, buildOptions } from "./runner.js";
import type { TaskPayload } from "./types.js";

/**
 * A live agent: one process that takes message after message, instead of a new
 * process for each one. Starting the agent costs seconds; handing a running one
 * its next message costs milliseconds.
 *
 * stdin: the opening payload (with or without a first `prompt`), then one
 * `{"prompt": …}` line per message, with `images` when it has some. stdout: the usual messages, and `turn_end`
 * after each turn. The process leaves on its own whenever carrying on could
 * differ from a fresh start: the server then starts a new one and resumes.
 */

/** Safety net: the server closes idle agents long before this. */
const IDLE_EXIT_MS = 30 * 60_000;

type SdkMessage = Record<string, unknown>;
type SdkQuery = AsyncIterable<SdkMessage> & { close(): void; setPermissionMode(mode: string): Promise<void> };
type QueryFn = (args: { prompt: unknown; options: Record<string, unknown> }) => SdkQuery;

export async function runLive(payload: TaskPayload, lines: AsyncIterator<string>): Promise<number> {
  const query = (await import("@anthropic-ai/claude-agent-sdk")).query as unknown as QueryFn;
  const settings = projectSettings();
  const inbox = new Inbox();
  const session = query({ prompt: inbox, options: await buildOptions(payload) });
  const agent = new LiveSession(session, inbox);
  const preread = payload.preread && !payload.prompt ? startPreread(query, payload) : null;

  try {
    let message: UserMessage | undefined = payload.prompt ? { prompt: payload.prompt, images: payload.images } : undefined;
    for (;;) {
      if (message === undefined) {
        const line = await firstOf(lines.next(), agent.ended, sleep(IDLE_EXIT_MS));
        // Closed by the server, died, started talking by itself, or forgotten.
        if (!line || typeof line !== "object" || line.done) return 0;
        message = parseMessage(line.value);
        if (message === undefined) {
          emit({ type: "error", error: "Invalid message on stdin" });
          return 1;
        }
        // CLAUDE.md, settings and skills are read once, at start.
        if (projectSettings() !== settings) {
          emit({ type: "restart" });
          return 0;
        }
      }
      // Its session only: the gateway lets the model finish reading, and has the
      // message wait for that instead of starting over.
      preread?.stop();
      const outcome = await agent.run(await withImages(message.prompt, message.images));
      message = undefined;
      if (outcome === "failed") return 1;
      emit({ type: "turn_end" });
      if (outcome === "finished") return 0;
    }
  } finally {
    preread?.stop();
    session.close();
  }
}

/** Has the provider read the fixed part of the prompt (tools, instructions,
 *  project notes) so its cache holds it. A separate throw-away session: nothing
 *  of it may show up in the conversation. */
function startPreread(query: QueryFn, payload: TaskPayload): { stop(): void } {
  let session: SdkQuery | undefined;
  let stopped = false;
  void (async () => {
    try {
      const options = await buildOptions(payload);
      if (stopped) return;
      session = query({
        prompt: "Reply with OK.",
        options: {
          ...options,
          maxTurns: 1,
          persistSession: false,
          env: {
            ...process.env,
            CLAUDE_CODE_MAX_OUTPUT_TOKENS: "16",
            // Tells the in-container gateway what this is for.
            ANTHROPIC_CUSTOM_HEADERS: [process.env.ANTHROPIC_CUSTOM_HEADERS, "x-vonzio-preread: 1"].filter(Boolean).join("\n"),
          },
        },
      });
      for await (const message of session) {
        // The model's first output means it has read everything before it.
        const event = message.event as { type?: string } | undefined;
        if (message.type === "result" || event?.type === "content_block_delta") break;
      }
    } catch {
      // Only a head start; the message itself reports any real problem.
    } finally {
      session?.close();
    }
  })();
  return { stop: () => { stopped = true; session?.close(); } };
}

/** The SDK side of a live agent: reads its messages for as long as it lives. */
class LiveSession {
  private turn: { id: string; reader: TurnReader; done: (o: TurnOutcome) => void } | null = null;
  private costUsd = 0;
  private backgroundTasks = 0;
  private planShown = false;
  /** Settles once the session can take no further message. */
  readonly ended: Promise<void>;

  constructor(private session: SdkQuery, private inbox: Inbox) {
    this.ended = this.pump(session);
  }

  async run(prompt: string | ContentBlock[]): Promise<TurnOutcome> {
    if (this.planShown) {
      // The answer to a plan: a yes must be able to change things.
      this.planShown = false;
      await firstOf(this.session.setPermissionMode("bypassPermissions").catch(() => {}), this.ended);
    }
    const id = randomUUID();
    const outcome = new Promise<TurnOutcome>((done) => {
      this.turn = { id, reader: new TurnReader(this.costUsd), done };
    });
    this.inbox.push(prompt, id);
    const result = await firstOf(outcome, this.ended.then(() => null));
    // The session was already gone when the message came in.
    if (result === null) {
      const turn = this.turn;
      this.turn = null;
      if (turn) turn.reader.failed(new Error("The agent stopped unexpectedly"));
      return "failed";
    }
    return result;
  }

  private settle(outcome: TurnOutcome): void {
    const turn = this.turn;
    this.turn = null;
    turn?.done(outcome);
  }

  private async pump(session: SdkQuery): Promise<void> {
    let closing = false;
    try {
      for await (const message of session) {
        if (message.type === "system" && message.subtype === "background_tasks_changed") {
          this.backgroundTasks = Array.isArray(message.tasks) ? message.tasks.length : 0;
        }
        if (!this.turn) {
          // Talking without having been asked: its output belongs to no message.
          if (message.type === "assistant" || message.type === "stream_event" || message.type === "result") return;
          continue;
        }
        const { id, reader } = this.turn;
        if (callsPlanTool(message)) this.planShown = true;
        const isResult = message.type === "result";
        if (isResult && typeof message.total_cost_usd === "number") this.costUsd = message.total_cost_usd;
        // The end of something else, such as the note a resumed session starts
        // with about a command that Stop killed. The answer is still to come.
        if (isResult && !closing && !answers(message, id)) continue;
        if (!reader.read(message)) return this.settle("failed");
        if (!isResult) continue;
        // Hitting the turn limit leaves the session usable; other errors don't.
        if (reader.hasFailed && message.subtype !== "error_max_turns") return this.settle("failed");
        if (this.backgroundTasks > 0) {
          // A command left running would make the agent speak up later, between
          // messages. End the way a one-message agent does: no more input, and
          // read until it leaves.
          closing = true;
          this.inbox.end();
        } else {
          this.settle("ready");
        }
      }
      this.settle(closing ? "finished" : "failed");
    } catch (err) {
      if (this.turn && !closing) this.turn.reader.failed(err);
      this.settle(closing ? "finished" : "failed");
    }
  }
}

function callsPlanTool(message: SdkMessage): boolean {
  const content = message.type === "assistant" && (message.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) && content.some((b: { type?: string; name?: string }) => b.type === "tool_use" && b.name === PLAN_TOOL);
}

/** Whether a result is the answer to the message with this id. */
function answers(result: SdkMessage, id: string): boolean {
  const ids = result.user_message_uuids ?? (result.user_message_uuid ? [result.user_message_uuid] : null);
  if (Array.isArray(ids)) return ids.includes(id);
  // Not every result names its message: then it isn't ours if it says it came
  // from elsewhere, or that ours is still waiting.
  const origin = (result.origin as { kind?: string } | undefined)?.kind;
  if (origin && origin !== "human") return false;
  return !(typeof result.queued_turn_count === "number" && result.queued_turn_count > 0);
}

/** ready: takes another message. finished: done, but leaving. failed: leaving. */
type TurnOutcome = "ready" | "finished" | "failed";

/** The user messages handed to the SDK, as they come in. */
class Inbox implements AsyncIterable<SdkMessage> {
  private queue: SdkMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(prompt: string | ContentBlock[], uuid: string): void {
    this.queue.push({ type: "user", uuid, message: { role: "user", content: prompt }, parent_tool_use_id: null });
    this.wake?.();
  }

  end(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SdkMessage> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = null;
    }
  }
}

interface UserMessage { prompt: string; images?: string[] }

function parseMessage(line: string): UserMessage | undefined {
  try {
    const { prompt, images } = JSON.parse(line) as { prompt?: unknown; images?: unknown };
    if (typeof prompt !== "string" || !prompt) return undefined;
    return { prompt, images: Array.isArray(images) ? images.filter((p) => typeof p === "string") : undefined };
  } catch {
    return undefined;
  }
}

/** Fingerprint of the files the agent reads only when it starts. */
export function projectSettings(workspace = process.cwd(), home = homedir()): string {
  const hash = createHash("sha256");
  const add = (path: string) => {
    let content: Buffer | string = "";
    try { content = readFileSync(path); } catch { /* absent */ }
    hash.update(`${path}\0${content.length}\0`).update(content);
  };
  const addFolder = (dir: string, file?: string) => {
    let names: string[] = [];
    try { names = readdirSync(dir).sort(); } catch { /* absent */ }
    for (const name of names) add(file ? join(dir, name, file) : join(dir, name));
  };
  for (const file of ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json"]) add(join(workspace, file));
  for (const root of [join(workspace, ".claude"), join(home, ".claude")]) {
    for (const file of ["CLAUDE.md", "settings.json", "settings.local.json"]) add(join(root, file));
    addFolder(join(root, "skills"), "SKILL.md");
    addFolder(join(root, "agents"));
    addFolder(join(root, "commands"));
  }
  return hash.digest("hex");
}

function sleep(ms: number): Promise<null> {
  return new Promise((resolve) => { setTimeout(() => resolve(null), ms).unref(); });
}

function firstOf<T>(...promises: Array<Promise<T>>): Promise<T>;
function firstOf<A, B, C = B>(a: Promise<A>, b: Promise<B>, c?: Promise<C>): Promise<A | B | C>;
function firstOf(...promises: Array<Promise<unknown> | undefined>): Promise<unknown> {
  return Promise.race(promises.filter(Boolean));
}
