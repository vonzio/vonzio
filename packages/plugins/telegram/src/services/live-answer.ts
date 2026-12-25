import { editFinal, retryAfter } from "./final-edit.js";
import { stripTelegramHtml } from "./telegram-service.js";

/** The Bot API calls an answer needs, already bound to one bot and one chat. */
export interface LiveAnswerApi {
  /** Resolves to the new message's id. */
  send(text: string, opts?: { html?: boolean; silent?: boolean }): Promise<number>;
  edit(messageId: number, text: string, opts?: { html?: boolean }): Promise<void>;
  remove(messageId: number): Promise<void>;
  typing(): void;
}

/** A finished block of text, ready for Telegram. */
export interface RenderedBlock {
  /** Standalone HTML, one entry per message. */
  chunks: string[];
  /** What follows the text: pictures, or the full answer as a file. */
  after?: () => Promise<void>;
}

export interface LiveAnswerOptions {
  render: (markdown: string) => Promise<RenderedBlock>;
  /** Told about each message that holds part of the answer. */
  onSent?: (messageIds: number[]) => void;
  onError?: (err: unknown, what: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export const WORKING_TEXT = "Working on it…";
/** The shortest gap between two edits. */
export const EDIT_INTERVAL_MS = 1500;
/** Lets a few words gather, so the notification on the phone says something. */
export const FIRST_TEXT_MS = 500;
const TYPING_REFRESH_MS = 4000;
const MAX_BACKOFF_MS = 30_000;
/** Telegram caps a message at 4096 characters; a growing text shows its end. */
const VISIBLE_TAIL = 3500;

const STEPS: Record<string, string> = {
  Bash: "Running a command…",
  Read: "Reading a file…",
  Write: "Writing a file…",
  Edit: "Editing a file…",
  MultiEdit: "Editing a file…",
  NotebookEdit: "Editing a file…",
  Grep: "Searching the files…",
  Glob: "Searching the files…",
  WebSearch: "Searching the web…",
  WebFetch: "Reading a web page…",
  Task: "Working with a subagent…",
  Agent: "Working with a subagent…",
  TodoWrite: "Planning…",
};

/** A tool call in words. Never its input: that may hold a path or a secret. */
export function stepText(tool: string): string {
  if (STEPS[tool]) return STEPS[tool];
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!mcp) return WORKING_TEXT;
  if (/web_?search/i.test(mcp[2])) return STEPS.WebSearch;
  if (/web_?fetch/i.test(mcp[2])) return STEPS.WebFetch;
  return `Using ${mcp[1].replace(/[_-]+/g, " ").trim()}…`;
}

/** One stretch of text between two tool calls, and the message showing it. */
interface Block {
  text: string;
  messageId?: number;
  shown?: string;
  /** Its last version is on the way: no more previews. */
  ended?: boolean;
}

/**
 * One turn's answer in a Telegram chat, from "Working on it…" to the final text.
 *
 * Until there is text, one silent message says what the agent is doing. Each
 * block of text is a message of its own, which grows as the agent writes, and
 * the status message goes away when it appears.
 *
 * Bot API calls run one after another, so an older edit never lands on a newer
 * one. `push` and `step` never wait and never throw.
 */
export class LiveAnswer {
  #block: Block = { text: "" };
  #status = WORKING_TEXT;
  #statusId: number | undefined;
  #statusShown: string | undefined;
  /** The last block a tool call completed, once it is in the chat. */
  #lastLanded: string | undefined;
  #closed = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #typing: ReturnType<typeof setInterval> | undefined;
  #lastCallAt = 0;
  #pausedUntil = 0;
  #failures = 0;
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly api: LiveAnswerApi, private readonly opts: LiveAnswerOptions) {}

  /** Say at once that the message was received. */
  start(): void {
    this.api.typing();
    this.#typing = setInterval(() => this.api.typing(), TYPING_REFRESH_MS);
    this.#typing.unref?.();
    this.#schedule(0);
  }

  /** A piece of the answer. */
  push(text: string): void {
    if (this.#closed) return;
    this.#block.text += text;
    if (this.#block.text.trim()) this.#schedule(FIRST_TEXT_MS);
  }

  /** The agent called a tool: the text before it is complete. */
  step(tool: string): void {
    if (this.#closed) return;
    this.#status = stepText(tool);
    if (this.#block.text.trim()) {
      const done = this.#nextBlock();
      this.#enqueue("block", async () => {
        await this.#land(done, done.text);
        this.#lastLanded = done.text.trim();
      });
    }
    this.#schedule(EDIT_INTERVAL_MS);
  }

  /** The turn is over. `text` is its last block, as the agent returned it. */
  finish(text?: string): Promise<void> {
    if (this.#closed) return this.#queue;
    const last = this.#close();
    // A turn that was cut short returns no text: keep what it wrote.
    const body = text?.trim() || last.text.trim();
    // A turn that ends on a tool call returns the block already shown.
    return this.#enqueue("answer", () =>
      !last.text.trim() && body && body === this.#lastLanded
        ? this.#dropStatus()
        : this.#land(last, body || "_Agent completed with no text output._"));
  }

  /**
   * The turn stopped early: a failure, a cancel, or a question to the user.
   * What was written stays, followed by `note` if there is one.
   */
  stop(note?: string): Promise<void> {
    if (this.#closed) {
      // It asked a question, then failed: that still has to be said.
      return note ? this.#enqueue("end", () => this.#patiently(() => this.api.send(note))) : this.#queue;
    }
    const last = this.#close();
    if (last.text.trim()) this.#enqueue("block", () => this.#land(last, last.text));
    return this.#enqueue("end", async () => {
      await this.#dropStatus();
      if (note) await this.#patiently(() => this.api.send(note));
    });
  }

  #nextBlock(): Block {
    const done = this.#block;
    done.ended = true;
    this.#block = { text: "" };
    return done;
  }

  #close(): Block {
    this.#closed = true;
    clearTimeout(this.#timer);
    clearInterval(this.#typing);
    const last = this.#block;
    last.ended = true;
    return last;
  }

  #enqueue(what: string, run: () => Promise<unknown>): Promise<void> {
    this.#queue = this.#queue.then(run).then(() => undefined, (err) => this.opts.onError?.(err, what));
    return this.#queue;
  }

  #schedule(minDelay: number): void {
    if (this.#timer || this.#closed) return;
    const now = Date.now();
    const at = Math.max(now + (this.#block.messageId === undefined ? minDelay : 0), this.#lastCallAt + (minDelay && EDIT_INTERVAL_MS), this.#pausedUntil);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const block = this.#block;
      void this.#enqueue("preview", () => this.#preview(block));
    }, at - now);
    this.#timer.unref?.();
  }

  async #preview(block: Block): Promise<void> {
    if (block.ended || this.#closed) return;
    this.#lastCallAt = Date.now();
    try {
      if (block.text.trim()) await this.#showText(block);
      else await this.#showStatus();
      this.#failures = 0;
    } catch (err) {
      // Telegram said how long to wait, or something is wrong: try again
      // later. The text keeps growing meanwhile, and nothing is lost.
      const wait = retryAfter(err);
      const backoff = Math.min(EDIT_INTERVAL_MS * 2 ** ++this.#failures, MAX_BACKOFF_MS);
      this.#pausedUntil = Date.now() + (wait === null ? backoff : wait * 1000);
      this.opts.onError?.(err, "preview");
    }
    if (!block.ended && this.#stale(block)) this.#schedule(EDIT_INTERVAL_MS);
  }

  #stale(block: Block): boolean {
    return block.text.trim() ? block.shown !== visible(block.text) : this.#statusShown !== this.#status;
  }

  async #showText(block: Block): Promise<void> {
    const text = visible(block.text);
    if (block.shown === text) return;
    // Plain text: half-written markdown is not valid markup.
    if (block.messageId === undefined) {
      block.messageId = await this.api.send(text);
      block.shown = text;
      await this.#dropStatus();
    } else {
      await this.api.edit(block.messageId, text);
      block.shown = text;
    }
  }

  async #showStatus(): Promise<void> {
    const text = this.#status;
    if (this.#statusShown === text) return;
    if (this.#statusId === undefined) this.#statusId = await this.api.send(text, { silent: true });
    else await this.api.edit(this.#statusId, text);
    this.#statusShown = text;
  }

  async #dropStatus(): Promise<void> {
    const id = this.#statusId;
    this.#statusId = this.#statusShown = undefined;
    if (id !== undefined) await this.api.remove(id).catch((err) => this.opts.onError?.(err, "status"));
  }

  /** Put a block's final text in its message, and the rest in new ones. */
  async #land(block: Block, markdown: string): Promise<void> {
    const { chunks, after } = await this.opts.render(markdown);
    const ids: number[] = [];
    let rest = chunks;
    if (block.messageId !== undefined && chunks[0] !== undefined) {
      const id = block.messageId;
      if (await editFinal((t, o) => this.api.edit(id, t, { html: !!o }), chunks[0], this.opts.sleep)) {
        ids.push(id);
        rest = chunks.slice(1);
      }
    }
    try {
      for (const chunk of rest) ids.push(await this.#sendFinal(chunk));
      // The unfinished preview, now that the whole text is below it.
      if (block.messageId !== undefined && !ids.includes(block.messageId)) await this.api.remove(block.messageId).catch(() => {});
    } finally {
      if (ids.length) this.opts.onSent?.(ids);
      await this.#dropStatus();
    }
    await after?.();
  }

  async #sendFinal(html: string): Promise<number> {
    try {
      return await this.#patiently(() => this.api.send(html, { html: true }));
    } catch (err) {
      this.opts.onError?.(err, "formatted text");
      return this.#patiently(() => this.api.send(stripTelegramHtml(html)));
    }
  }

  /** Waits once when Telegram limits the rate. */
  async #patiently<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      const wait = retryAfter(err);
      if (wait === null || wait * 1000 > MAX_BACKOFF_MS) throw err;
      await (this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(wait * 1000);
      return call();
    }
  }
}

function visible(raw: string): string {
  // Telegram drops the spaces at the end, and refuses an edit that changes nothing.
  const text = raw.trimEnd();
  return text.length > VISIBLE_TAIL ? "…" + text.slice(-VISIBLE_TAIL) : text;
}
