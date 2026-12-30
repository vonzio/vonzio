import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the Agent SDK before importing runner
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: vi.fn(),
  tool: vi.fn((name: string) => ({ name })),
  createSdkMcpServer: vi.fn((server: unknown) => server),
}));

import { runTask } from "./runner.js";
import { query } from "@anthropic-ai/claude-agent-sdk";

const mockQuery = vi.mocked(query);

describe("runTask", () => {
  let output: string[];

  beforeEach(() => {
    output = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      output.push(chunk.toString());
      return true;
    });
  });

  function mockMessages(messages: Record<string, unknown>[]) {
    mockQuery.mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        for (const msg of messages) {
          yield msg;
        }
      },
    } as ReturnType<typeof query>);
  }

  function parsedOutput(): Record<string, unknown>[] {
    return output
      .join("")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));
  }

  it("tells now and then that it is busy, but not because a command still runs", async () => {
    vi.useFakeTimers();
    const think = { type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "…" } } };
    const waiting = { type: "tool_progress", tool_use_id: "t1", elapsed_time_seconds: 40 };
    mockQuery.mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        for (const message of [think, waiting, think, think]) {
          vi.advanceTimersByTime(message === waiting ? 40_000 : 20_000);
          yield message;
        }
      },
    } as ReturnType<typeof query>);
    await runTask({ prompt: "x" });
    vi.useRealTimers();
    // 20 s: too soon. 60 s: only a running command. 80 s: said. 100 s: too soon.
    expect(parsedOutput().filter((m) => m.type === "activity")).toHaveLength(1);
  });

  it("reports a failed tool call, which PostToolUse doesn't", async () => {
    mockMessages([
      { type: "assistant", message: { content: [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "false" } },
        { type: "tool_use", id: "t2", name: "mcp__vonzio-web__read_page", input: { url: "https://a.example" } },
        { type: "tool_use", id: "t3", name: "Read", input: { file_path: "/a" } },
      ] } },
      { type: "user", message: { content: [
        { type: "tool_result", tool_use_id: "t1", is_error: true, content: "Exit code 1" },
        { type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "404" }] },
        { type: "tool_result", tool_use_id: "t3", content: "fine" },
      ] } },
    ]);
    await runTask({ prompt: "x" });
    const messages = parsedOutput();
    expect(messages.filter((m) => m.type === "tool_use").map((m) => m.id)).toEqual(["t1", "t2", "t3"]);
    expect(messages.filter((m) => m.type === "tool_result")).toEqual([
      { type: "tool_result", id: "t1", tool: "Bash", output: "Exit code 1", is_error: true },
      { type: "tool_result", id: "t2", tool: "WebFetch", output: "404", is_error: true },
    ]);
  });

  it("limits the tools sent to the ones the agent has", async () => {
    mockMessages([]);
    await runTask({ prompt: "x", tools: ["Read"], allowed_tools: ["Read"], has_skills: true, agents: { a: { description: "d", prompt: "p" } } });
    const options = (mockQuery.mock.lastCall![0] as { options: Record<string, unknown> }).options;
    expect(options.tools).toEqual(["Read", "Agent", "Skill"]);
  });

  it("offers the page reader in place of WebFetch", async () => {
    mockMessages([]);
    const agents = { a: { description: "d", prompt: "p", tools: ["Read", "WebFetch"] } };
    await runTask({ prompt: "x", tools: ["Read", "WebFetch"], allowed_tools: ["WebFetch"], agents });
    const options = (mockQuery.mock.lastCall![0] as { options: Record<string, unknown> }).options;
    expect(options.tools).toEqual(["Read", "Agent"]);
    expect(options.disallowedTools).toEqual(["WebFetch"]);
    expect(options.allowedTools).toEqual(["mcp__vonzio-web__read_page", "Agent"]);
    expect(options.mcpServers).toHaveProperty("vonzio-web");
    expect(options.agents).toMatchObject({ a: { tools: ["Read", "mcp__vonzio-web__read_page"] } });
  });

  it.each([{ tools: ["Read"] }, { disallowed_tools: ["WebFetch"] }])("offers no page reader to an agent without WebFetch (%j)", async (payload) => {
    mockMessages([]);
    await runTask({ prompt: "x", ...payload });
    const options = (mockQuery.mock.lastCall![0] as { options: Record<string, unknown> }).options;
    expect(options.mcpServers).toBeUndefined();
  });

  it("drops WebSearch when the provider has no search", async () => {
    vi.stubEnv("LLM_GATEWAY_MODE", "openai");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:1");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ available: false })));
    mockMessages([]);
    await runTask({ prompt: "x", tools: ["Read", "WebSearch"] });
    const options = (mockQuery.mock.lastCall![0] as { options: Record<string, unknown> }).options;
    expect(options.disallowedTools).toEqual(["WebSearch", "WebFetch"]);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("emits init message with session_id", async () => {
    mockMessages([
      { type: "system", subtype: "init", session_id: "sess_abc" },
      { type: "result", subtype: "success", result: "done", session_id: "sess_abc", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01, num_turns: 1 },
    ]);

    await runTask({ prompt: "Hello" });
    const msgs = parsedOutput();

    expect(msgs[0]).toEqual({ type: "init", session_id: "sess_abc" });
  });

  it("emits token messages from stream events", async () => {
    mockMessages([
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hello " },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "world" },
        },
      },
      { type: "result", subtype: "success", result: "Hello world", session_id: "s1", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01, num_turns: 1 },
    ]);

    await runTask({ prompt: "test" });
    const msgs = parsedOutput();

    const tokens = msgs.filter((m) => m.type === "token");
    expect(tokens).toHaveLength(2);
    expect(tokens[0].text).toBe("Hello ");
    expect(tokens[1].text).toBe("world");
  });

  const RESULT = { type: "result", subtype: "success", result: "Hello world", session_id: "s1", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01, num_turns: 1 };
  const start = (id: string, parent: string | null = null) => ({ type: "stream_event", parent_tool_use_id: parent, event: { type: "message_start", message: { id } } });
  const delta = (text: string, parent: string | null = null) => ({ type: "stream_event", parent_tool_use_id: parent, event: { type: "content_block_delta", delta: { type: "text_delta", text } } });

  it("asks the SDK for partial messages", async () => {
    mockMessages([RESULT]);
    await runTask({ prompt: "test" });
    expect(mockQuery.mock.lastCall?.[0].options?.includePartialMessages).toBe(true);
  });

  it("emits streamed text once, and still emits the message's tool calls", async () => {
    mockMessages([
      start("m1"), delta("Hello "), delta("world"),
      { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Hello world" }] } },
      { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } },
      RESULT,
    ]);
    await runTask({ prompt: "test" });
    const msgs = parsedOutput();
    expect(msgs.filter((m) => m.type === "token").map((m) => m.text)).toEqual(["Hello ", "world"]);
    expect(msgs.filter((m) => m.type === "tool_use")).toEqual([{ type: "tool_use", tool: "Bash", input: { command: "ls" } }]);
  });

  it("emits the text of a message that was not streamed", async () => {
    mockMessages([
      start("m1"), delta("one"),
      { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "one" }] } },
      { type: "assistant", message: { id: "m2", content: [{ type: "text", text: "two" }] } },
      RESULT,
    ]);
    await runTask({ prompt: "test" });
    expect(parsedOutput().filter((m) => m.type === "token").map((m) => m.text)).toEqual(["one", "two"]);
  });

  it("does not stream a subagent's text into the reply", async () => {
    mockMessages([start("sub", "tool_1"), delta("internal", "tool_1"), RESULT]);
    await runTask({ prompt: "test" });
    expect(parsedOutput().filter((m) => m.type === "token")).toEqual([]);
  });

  it("emits result on success", async () => {
    mockMessages([
      {
        type: "result",
        subtype: "success",
        result: "Analysis complete",
        session_id: "sess_1",
        usage: { input_tokens: 100, output_tokens: 50 },
        total_cost_usd: 0.05,
        num_turns: 3,
      },
    ]);

    await runTask({ prompt: "analyze" });
    const msgs = parsedOutput();

    const result = msgs.find((m) => m.type === "result") as Record<string, unknown>;
    expect(result.session_id).toBe("sess_1");
    expect(result.result).toEqual({
      text: "Analysis complete",
      input_tokens: 100,
      output_tokens: 50,
      cost_usd: 0.05,
      turns: 3,
    });
  });

  it("emits error on failure", async () => {
    mockMessages([
      { type: "result", subtype: "error" },
    ]);

    await runTask({ prompt: "fail" });
    const msgs = parsedOutput();

    const err = msgs.find((m) => m.type === "error");
    expect(err).toBeTruthy();
    expect((err as Record<string, unknown>).error).toContain("Agent failed");
  });

  it("reports a failed API call once, as an error without the SDK prefix", async () => {
    const text = "Failed to authenticate. API Error: 401 Unauthorized";
    mockQuery.mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        yield { type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text }] } };
        yield { type: "result", subtype: "success", is_error: true, result: text, session_id: "s", usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, num_turns: 1 };
        throw new Error(`Claude Code returned an error result: ${text}`);
      },
    } as unknown as ReturnType<typeof query>);

    await runTask({ prompt: "hi" });
    const msgs = parsedOutput();

    expect(msgs.filter((m) => m.type === "token")).toEqual([]);
    expect(msgs.filter((m) => m.type === "error")).toEqual([{ type: "error", error: text }]);
    expect((msgs.find((m) => m.type === "result") as { result: { text: string } }).result.text).toBe("");
  });

  it("aborts instead of retrying a rejected key", async () => {
    let pulledAfterRetry = false;
    mockQuery.mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        yield { type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 401, error: "authentication_failed" };
        pulledAfterRetry = true;
        yield { type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 1000, error_status: 401, error: "authentication_failed" };
      },
    } as unknown as ReturnType<typeof query>);

    await runTask({ prompt: "hi" });
    const opts = (mockQuery.mock.calls.at(-1)?.[0] as { options: { abortController: AbortController } }).options;

    expect(pulledAfterRetry).toBe(false);
    expect(opts.abortController.signal.aborted).toBe(true);
    expect(parsedOutput().filter((m) => m.type === "error")).toEqual([{ type: "error", error: "API Error: 401 Unauthorized" }]);
  });

  it("keeps retrying transient failures", async () => {
    mockMessages([
      { type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: "overloaded" },
      { type: "result", subtype: "success", result: "ok", session_id: "s", usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, num_turns: 1 },
    ]);
    await runTask({ prompt: "hi" });
    const msgs = parsedOutput();
    expect(msgs.some((m) => m.type === "error")).toBe(false);
    expect((msgs.find((m) => m.type === "result") as { result: { text: string } }).result.text).toBe("ok");
  });

  it("strips the SDK prefix from a thrown failure", async () => {
    mockQuery.mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        throw new Error("Claude Code returned an error result: something broke");
      },
    } as unknown as ReturnType<typeof query>);
    await runTask({ prompt: "hi" });
    expect(parsedOutput()).toEqual([{ type: "error", error: "something broke" }]);
  });

  it("resumes session when resume flag is set", async () => {
    mockMessages([
      { type: "result", subtype: "success", result: "ok", session_id: "s", usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, num_turns: 1 },
    ]);

    await runTask({
      prompt: "test prompt",
      allowed_tools: ["Read", "Grep"],
      max_turns: 10,
      max_budget_usd: 1.5,
      session_id: "resume_sess",
      resume: true,
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: "test prompt",
      options: expect.objectContaining({
        allowedTools: ["Read", "Grep"],
        maxTurns: 10,
        maxBudgetUsd: 1.5,
        resume: "resume_sess",
      }),
    });
    // sessionId should NOT be set when resuming
    expect(mockQuery.mock.calls[0][0].options.sessionId).toBeUndefined();
  });

  it("does not set resume on first turn (no resume flag)", async () => {
    mockMessages([
      { type: "result", subtype: "success", result: "ok", session_id: "s", usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, num_turns: 1 },
    ]);

    await runTask({
      prompt: "first turn",
      session_id: "my-session-uuid",
      // resume not set = first turn → SDK generates its own session ID
    });

    // Should NOT have resume set on first turn
    expect(mockQuery.mock.calls[0][0].options.resume).toBeUndefined();
  });
});
