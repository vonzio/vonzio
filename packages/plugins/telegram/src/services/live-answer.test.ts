import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EDIT_INTERVAL_MS, LiveAnswer, WORKING_TEXT, stepText, type RenderedBlock } from "./live-answer.js";

/** A chat that keeps what a user would see, and every call made. */
function fakeChat() {
  let next = 1;
  const messages = new Map<number, string>();
  const calls: string[] = [];
  const failures: Array<{ on: "send" | "edit"; error: Error }> = [];
  let delay = 0;
  const step = async (on: "send" | "edit") => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const i = failures.findIndex((f) => f.on === on);
    if (i >= 0) throw failures.splice(i, 1)[0].error;
  };
  return {
    messages, calls, failures,
    slow: (ms: number) => { delay = ms; },
    shown: () => [...messages.values()],
    api: {
      send: async (text: string, o?: { html?: boolean; silent?: boolean }) => {
        calls.push(`send${o?.silent ? " silent" : ""}: ${text}`);
        await step("send");
        messages.set(next, o?.html ? `<html>${text}` : text);
        return next++;
      },
      edit: async (id: number, text: string, o?: { html?: boolean }) => {
        calls.push(`edit: ${text}`);
        await step("edit");
        messages.set(id, o?.html ? `<html>${text}` : text);
      },
      remove: async (id: number) => { messages.delete(id); },
      typing: vi.fn(),
    },
  };
}

function live(chat: ReturnType<typeof fakeChat>, render?: (md: string) => Promise<RenderedBlock>) {
  const sent: number[][] = [];
  const answer = new LiveAnswer(chat.api, {
    render: render ?? (async (md) => ({ chunks: [md] })),
    onSent: (ids) => sent.push(ids),
  });
  return { answer, sent };
}

const limited = (s: number) => new Error(`Telegram API error (editMessageText): Too Many Requests: retry after ${s}`);
/** Let a promise that needs timers settle. */
async function settle<T>(p: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(60_000);
  return p;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("LiveAnswer", () => {
  it("says it is working at once, then the step, then only the answer", async () => {
    const chat = fakeChat();
    const { answer, sent } = live(chat);
    answer.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.calls).toEqual([`send silent: ${WORKING_TEXT}`]);
    answer.step("Bash");
    await vi.advanceTimersByTimeAsync(EDIT_INTERVAL_MS);
    expect(chat.shown()).toEqual(["Running a command…"]);
    answer.push("Hello ");
    answer.push("there");
    await vi.advanceTimersByTimeAsync(EDIT_INTERVAL_MS);
    expect(chat.shown()).toEqual(["Hello there"]);
    await settle(answer.finish("Hello there, Amen"));
    expect(chat.shown()).toEqual(["<html>Hello there, Amen"]);
    expect(sent).toEqual([[2]]);
  });

  it("edits at most once per interval", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    for (let i = 0; i < 100; i++) {
      answer.push("x");
      await vi.advanceTimersByTimeAsync(100);
    }
    // 10 s of text
    expect(chat.calls.length).toBeLessThanOrEqual(1 + Math.ceil(10_000 / EDIT_INTERVAL_MS));
    await settle(answer.finish());
  });

  it("keeps each block of text between tool calls as its own message", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    answer.push("First.");
    await vi.advanceTimersByTimeAsync(3000);
    answer.step("Read");
    await vi.advanceTimersByTimeAsync(3000);
    expect(chat.shown()).toEqual(["<html>First.", "Reading a file…"]);
    answer.push("Second.");
    await vi.advanceTimersByTimeAsync(3000);
    await settle(answer.finish("Second."));
    expect(chat.shown()).toEqual(["<html>First.", "<html>Second."]);
  });

  it("does not repeat a block that a tool call already completed", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    answer.push("Done.");
    answer.step("Write");
    await vi.advanceTimersByTimeAsync(5000);
    await settle(answer.finish("Done."));
    expect(chat.shown()).toEqual(["<html>Done."]);
  });

  it("posts the answer once when the turn ends while the first message is being sent", async () => {
    const chat = fakeChat();
    chat.slow(2000);
    const { answer } = live(chat);
    answer.start();
    answer.push("Hi");
    await vi.advanceTimersByTimeAsync(100);
    await settle(answer.finish("Hi"));
    expect(chat.shown()).toEqual(["<html>Hi"]);
  });

  it("does not mix a block with the next one when a tool call comes while it is being sent", async () => {
    const chat = fakeChat();
    chat.slow(2000);
    const { answer } = live(chat);
    answer.start();
    answer.push("One");
    await vi.advanceTimersByTimeAsync(4500);
    answer.step("Bash");
    answer.push("Two");
    await vi.advanceTimersByTimeAsync(20_000);
    await settle(answer.finish("Two"));
    expect(chat.shown()).toEqual(["<html>One", "<html>Two"]);
  });

  it("keeps the text when the first message fails", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    chat.failures.push({ on: "send", error: new Error("network") }, { on: "send", error: new Error("network") });
    answer.start();
    answer.push("Hello");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(chat.shown()).toEqual(["Hello"]);
    await settle(answer.finish("Hello"));
    expect(chat.shown()).toEqual(["<html>Hello"]);
  });

  it("stops editing for as long as Telegram asks", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    answer.push("a");
    await vi.advanceTimersByTimeAsync(3000);
    chat.failures.push({ on: "edit", error: limited(10) });
    answer.push("b");
    await vi.advanceTimersByTimeAsync(EDIT_INTERVAL_MS);
    const before = chat.calls.length;
    answer.push("c");
    await vi.advanceTimersByTimeAsync(8000);
    expect(chat.calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(3000);
    expect(chat.shown()).toEqual(["abc"]);
    await settle(answer.finish());
  });

  it("sends the final text again when Telegram limits the rate or refuses the format", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    chat.failures.push({ on: "send", error: limited(5) }, { on: "send", error: new Error("can't parse entities") });
    await settle(answer.finish("<b>Hi</b>"));
    expect(chat.shown()).toEqual(["Hi"]);
  });

  it("replaces a message that can no longer be edited", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    answer.push("Hel");
    await vi.advanceTimersByTimeAsync(3000);
    chat.failures.push(...[1, 2].map(() => ({ on: "edit" as const, error: new Error("message can't be edited") })));
    await settle(answer.finish("Hello"));
    expect(chat.shown()).toEqual(["<html>Hello"]);
  });

  it("keeps what was written when it stops, and ignores what comes later", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    answer.push("Half an ans");
    await vi.advanceTimersByTimeAsync(3000);
    await settle(answer.stop("Stopped."));
    answer.push("wer");
    answer.step("Bash");
    await settle(answer.finish("Half an answer"));
    expect(chat.shown()).toEqual(["<html>Half an ans", "Stopped."]);
  });

  it("keeps what was written when the turn is cut short and returns no text", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.push("A long partial answer");
    await vi.advanceTimersByTimeAsync(3000);
    await settle(answer.finish(""));
    expect(chat.shown()).toEqual(["<html>A long partial answer"]);
  });

  it("still says why it failed after it asked a question", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    await settle(answer.stop());
    await settle(answer.stop("It failed"));
    expect(chat.shown()).toEqual(["It failed"]);
  });

  it("does not edit for spaces at the end", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.push("Hello");
    await vi.advanceTimersByTimeAsync(3000);
    answer.push("\n\n");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chat.calls).toEqual(["send: Hello"]);
    await settle(answer.finish());
  });

  it("leaves nothing behind when it stops before any text", async () => {
    const chat = fakeChat();
    const { answer } = live(chat);
    answer.start();
    await vi.advanceTimersByTimeAsync(0);
    await settle(answer.stop());
    expect(chat.shown()).toEqual([]);
    const typed = chat.api.typing.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chat.api.typing.mock.calls.length).toBe(typed);
  });

  it("puts files after the text, and records every part", async () => {
    const chat = fakeChat();
    const { answer, sent } = live(chat, async () => ({
      chunks: ["one", "two"],
      after: async () => { chat.calls.push("photo"); },
    }));
    await settle(answer.finish("x"));
    expect(chat.calls).toEqual(["send: one", "send: two", "photo"]);
    expect(sent).toEqual([[1, 2]]);
  });
});

describe("stepText", () => {
  it("names tools in words, and never by their id", () => {
    expect(stepText("Bash")).toBe("Running a command…");
    expect(stepText("mcp__vonzio-web__web_search")).toBe("Searching the web…");
    expect(stepText("mcp__google_drive__list_files")).toBe("Using google drive…");
    expect(stepText("SomethingNew")).toBe(WORKING_TEXT);
  });
});
