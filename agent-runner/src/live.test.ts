import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: vi.fn() }));

import { query } from "@anthropic-ai/claude-agent-sdk";
import { projectSettings, runLive } from "./live.js";

type Msg = Record<string, unknown>;
const mockQuery = vi.mocked(query);

/** A session that answers each user message with what `answer` returns. */
function session(answer: (text: string, n: number) => Msg[]) {
  const seen: string[] = [];
  const close = vi.fn();
  mockQuery.mockImplementation((({ prompt }: { prompt: AsyncIterable<{ message: { content: string } }> }) => ({
    close,
    async *[Symbol.asyncIterator]() {
      for await (const m of prompt) {
        seen.push(m.message.content);
        yield { type: "system", subtype: "init", session_id: "sdk-1" };
        yield* answer(m.message.content, seen.length);
      }
    },
  })) as unknown as typeof query);
  return { seen, close };
}

const result = (text: string, total: number, extra: Msg = {}): Msg =>
  ({ type: "result", subtype: "success", result: text, session_id: "sdk-1", num_turns: 1, total_cost_usd: total, usage: { input_tokens: 5, output_tokens: 2 }, ...extra });

/** stdin: hands over the next line only when the test sends it. */
function stdin() {
  const lines: Array<IteratorResult<string>> = [];
  let wake: (() => void) | null = null;
  const add = (r: IteratorResult<string>) => { lines.push(r); wake?.(); };
  return {
    send: (prompt: string) => add({ value: JSON.stringify({ prompt }), done: false }),
    end: () => add({ value: undefined, done: true }),
    iterator: {
      async next() {
        while (!lines.length) await new Promise<void>((r) => { wake = r; });
        return lines.shift()!;
      },
    } as AsyncIterator<string>,
  };
}

describe("runLive", () => {
  let out: string[];
  let dir: string;
  let cwd: ReturnType<typeof vi.spyOn>;
  const messages = () => out.join("").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Msg);
  const types = () => messages().map((m) => m.type);
  const turns = (n: number) => vi.waitFor(() => expect(types().filter((t) => t === "turn_end")).toHaveLength(n));

  beforeEach(() => {
    mockQuery.mockReset();
    out = [];
    vi.spyOn(process.stdout, "write").mockImplementation((c) => { out.push(String(c)); return true; });
    dir = mkdtempSync(join(tmpdir(), "live-"));
    cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
  });
  afterEach(() => { cwd.mockRestore(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

  it("answers several messages in one session, each with its own cost", async () => {
    const s = session((t, n) => [result(`re: ${t}`, n * 0.5)]);
    const input = stdin();
    const run = runLive({ prompt: "one", live: true }, input.iterator);
    await turns(1);
    input.send("two");
    await turns(2);
    input.end();
    expect(await run).toBe(0);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(s.seen).toEqual(["one", "two"]);
    const results = messages().filter((m) => m.type === "result").map((m) => m.result as Msg);
    expect(results.map((r) => [r.text, r.cost_usd])).toEqual([["re: one", 0.5], ["re: two", 0.5]]);
    expect(types()).toEqual(["init", "result", "turn_end", "init", "result", "turn_end"]);
  });

  it("stays open after the turn limit, and leaves after any other error", async () => {
    session((_t, n) => [result("", n, { subtype: n === 1 ? "error_max_turns" : "error_during_execution" })]);
    const input = stdin();
    const run = runLive({ prompt: "one", live: true }, input.iterator);
    await turns(1);
    input.send("two");
    expect(await run).toBe(1);
    expect(types()).toEqual(["init", "result", "error", "turn_end", "init", "result", "error"]);
  });

  it("refuses a message when project settings changed since it started", async () => {
    const s = session((t) => [result(t, 0)]);
    const input = stdin();
    const run = runLive({ prompt: "one", live: true }, input.iterator);
    await turns(1);
    writeFileSync(join(dir, "CLAUDE.md"), "new rules");
    input.send("two");
    expect(await run).toBe(0);
    expect(types().at(-1)).toBe("restart");
    expect(s.seen).toEqual(["one"]);
  });

  it("does not take the end of the session's own turn for the answer", async () => {
    session((t) => [
      result("", 0.1, { origin: { kind: "task-notification" } }),
      result("", 0.1, { user_message_uuids: ["another"] }),
      result("", 0.1, { queued_turn_count: 1 }),
      result(`re: ${t}`, 0.2),
    ]);
    const input = stdin();
    const run = runLive({ prompt: "one", live: true }, input.iterator);
    await turns(1);
    input.end();
    await run;
    const results = messages().filter((m) => m.type === "result").map((m) => m.result as Msg);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ text: "re: one", cost_usd: 0.2 });
  });

  it("leaves after a turn that left a command running in the background", async () => {
    session((t) => [{ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b" }] }, result(t, 0)]);
    const run = runLive({ prompt: "one", live: true }, stdin().iterator);
    expect(await run).toBe(0);
    expect(types()).toEqual(["init", "result", "turn_end"]);
  });

  it("leaves when the session talks without having been asked", async () => {
    let speak!: () => void;
    mockQuery.mockReturnValue({
      close: vi.fn(),
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((r) => { speak = r; });
        yield { type: "assistant", message: { content: [{ type: "text", text: "hm" }] } };
      },
    } as unknown as ReturnType<typeof query>);
    const run = runLive({ prompt: "", live: true }, stdin().iterator);
    await vi.waitFor(() => expect(speak).toBeDefined());
    speak();
    expect(await run).toBe(0);
    expect(messages()).toEqual([]);
  });

  it("pre-reads in a separate session the first message waits for", async () => {
    const order: string[] = [];
    let read!: () => void;
    const inner = session((t) => { order.push("message"); return [result(t, 0)]; });
    const live = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(((args: { prompt: unknown; options: Msg }) => {
      if (typeof args.prompt !== "string") return live(args as never);
      expect(args.options).toMatchObject({ persistSession: false, maxTurns: 1 });
      return {
        close: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise<void>((r) => { read = r; });
          order.push("pre-read");
          yield { type: "stream_event", event: { type: "content_block_delta" } };
        },
      };
    }) as unknown as typeof query);
    const input = stdin();
    const run = runLive({ prompt: "", live: true, preread: true }, input.iterator);
    await vi.waitFor(() => expect(read).toBeDefined());
    input.send("hello");
    await new Promise((r) => setTimeout(r, 30));
    expect(inner.seen).toEqual([]);
    read();
    await turns(1);
    input.end();
    await run;
    expect(order).toEqual(["pre-read", "message"]);
    expect(types()).toEqual(["init", "result", "turn_end"]);
  });
});

describe("projectSettings", () => {
  it("changes with a skill's instructions, not with other files", () => {
    const dir = mkdtempSync(join(tmpdir(), "settings-"));
    const before = projectSettings(dir, dir);
    writeFileSync(join(dir, "notes.txt"), "x");
    expect(projectSettings(dir, dir)).toBe(before);
    mkdirSync(join(dir, ".claude/skills/a"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/a/SKILL.md"), "do it");
    expect(projectSettings(dir, dir)).not.toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });
});
