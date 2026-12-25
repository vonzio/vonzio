/**
 * End to end through the HTTP server: an Anthropic Messages request in, byok's
 * upstream call stubbed at `fetch`, Anthropic SSE (or JSON) out.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import http from "node:http";
import { createServer, configFromEnv } from "../src/server.js";
import { refusesImages } from "../src/byok-handler.js";
import { relocateToolResultImages, rewriteMessagesBody } from "../src/passthrough.js";

let server: http.Server;
let port: number;

beforeEach(async () => {
  server = createServer({ mode: "openai", target: "https://llm.example/v1", raw: false, port: 0 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((r) => server.close(() => r()));
});

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "x-api-key": "sk-test", "content-length": Buffer.byteLength(data), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

const sse = (lines: string[]) => lines.map((l) => `data: ${l}`).join("\n\n") + "\n\ndata: [DONE]\n\n";

const ANTHROPIC_REQ = {
  model: "claude-sonnet-4-6",
  system: "Be brief.",
  messages: [{ role: "user", content: "Price of the blue mug?" }],
  tools: [{ name: "get_price", description: "d", input_schema: { type: "object", properties: { product: { type: "string" } } } }],
  max_tokens: 1024,
  stream: true,
};

describe("a read-ahead of the instructions", () => {
  const notes = { role: "system", content: "# Environment" };
  const saying = (text: string) => ({ ...ANTHROPIC_REQ, messages: [{ role: "user", content: [{ type: "text", text: "<system-reminder>\nToday\n</system-reminder>\n" }, { type: "text", text }] }, notes] });
  const ahead = (post: PostFn) => post("/v1/messages", saying("Reply with OK."), { "x-vonzio-preread": "1" });
  const answer = () => new Response(sse(['{"choices":[{"delta":{"content":"Hi"}}]}', '{"choices":[{"delta":{},"finish_reason":"stop"}]}']), { status: 200, headers: { "content-type": "text/event-stream" } });
  const sent = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body) as { messages: Array<{ role: string; content: string }>; max_tokens: number };
  type PostFn = typeof post;

  // The gateway remembers whether the agent has asked something: a fresh one each.
  let own: http.Server;
  let ownPost: PostFn;
  beforeEach(async () => {
    vi.resetModules();
    own = (await import("../src/server.js")).createServer({ mode: "openai", target: "https://llm.example/v1", raw: false, port: 0 });
    await new Promise<void>((r) => own.listen(0, "127.0.0.1", r));
    const ownPort = (own.address() as { port: number }).port;
    ownPost = async (...args) => {
      const shared = port;
      port = ownPort;
      try { return await post(...args); } finally { port = shared; }
    };
  });
  afterEach(async () => { await new Promise<void>((r) => own.close(() => r())); });

  /** Upstream that answers only when told to. */
  const held = () => {
    const calls: Array<{ call: unknown[]; signal: AbortSignal; answer: () => void }> = [];
    vi.stubGlobal("fetch", vi.fn((...args: unknown[]) => new Promise<Response>((resolve, reject) => {
      const signal = (args[1] as { signal: AbortSignal }).signal;
      signal.addEventListener("abort", () => reject(new Error("aborted")));
      calls.push({ call: args, signal, answer: () => resolve(answer()) });
    })));
    return calls;
  };
  const pause = () => new Promise((r) => setTimeout(r, 40));

  it("ends before the user's words, so the message carries on from it", async () => {
    const calls = held();
    const first = ahead(ownPost);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const message = ownPost("/v1/messages", saying("Hello"));
    await pause();
    expect(calls).toHaveLength(1); // waits for the read-ahead
    calls[0].answer();
    expect((await first).text).toContain('"text":"OK"');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1].answer();
    expect((await message).text).toContain('"text":"Hi"');

    const [read, asked] = calls.map((c) => sent(c.call));
    expect(asked.messages.slice(0, -1)).toEqual(read.messages);
    expect(asked.messages.at(-1)).toEqual({ role: "user", content: "Hello" });
    expect(read.messages.at(-1)!.content).toContain("Today");
    expect(read.max_tokens).toBe(1);
  });

  it("runs to its end when the agent hangs up", async () => {
    const calls = held();
    const body = JSON.stringify(saying("Reply with OK."));
    const req = http.request({ host: "127.0.0.1", port: (own.address() as { port: number }).port, path: "/v1/messages", method: "POST", headers: { "x-vonzio-preread": "1" } });
    req.on("error", () => {});
    req.end(body);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    req.destroy();
    await pause();
    expect(calls[0].signal.aborted).toBe(false);
    calls[0].answer();
  });

  it("gives way to a message for another model", async () => {
    const calls = held();
    const first = ahead(ownPost);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const message = ownPost("/v1/messages", { ...saying("Hello"), model: "other" });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].signal.aborted).toBe(true);
    calls[1].answer();
    expect((await message).status).toBe(200);
    expect((await first).status).toBe(200);
  });

  it("does not hold the message back when it fails", async () => {
    const fetchSpy = vi.fn(async () => answer()).mockImplementationOnce(async () => new Response("no", { status: 400 }));
    vi.stubGlobal("fetch", fetchSpy);
    const [first, message] = await Promise.all([ahead(ownPost), pause().then(() => ownPost("/v1/messages", saying("Hello")))]);
    expect(first.status).toBe(200);
    expect(message.text).toContain('"text":"Hi"');
  });

  it("joins the user's messages for a server that wants roles to alternate, and remembers", async () => {
    const fetchSpy = vi.fn(async (...args: unknown[]) => sent(args).messages.filter((m) => m.role === "user").length > 1
      ? new Response('{"error":{"message":"Conversation roles must alternate user/assistant/user/assistant/..."}}', { status: 400 })
      : answer());
    vi.stubGlobal("fetch", fetchSpy);
    for (const calls of [2, 3]) {
      expect((await ownPost("/v1/messages", saying("Hello"))).text).toContain('"text":"Hi"');
      expect(fetchSpy).toHaveBeenCalledTimes(calls);
    }
    expect(sent(fetchSpy.mock.calls[2]).messages.at(-1)!.content).toMatch(/# Environment[^]*Today[^]*Hello$/);
  });

  it("leaves pictures out for a model that takes none, and remembers", async () => {
    const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const fetchSpy = vi.fn(async (...args: unknown[]) => (args[1] as { body: string }).body.includes("image_url")
      ? new Response('{"error":{"message":"this model does not support image input"}}', { status: 400 })
      : answer());
    vi.stubGlobal("fetch", fetchSpy);
    for (const calls of [2, 3]) {
      const body = { ...ANTHROPIC_REQ, messages: [{ role: "user", content: [picture, { type: "text", text: "What is it?" }] }] };
      expect((await ownPost("/v1/messages", body)).text).toContain('"text":"Hi"');
      expect(fetchSpy).toHaveBeenCalledTimes(calls);
    }
    expect(sent(fetchSpy.mock.calls[2]).messages.at(-1)!.content).toMatch(/can't see[^]*What is it\?$/);
  });

  it("is skipped once the agent has asked something", async () => {
    const fetchSpy = vi.fn(async () => answer());
    vi.stubGlobal("fetch", fetchSpy);
    await ownPost("/v1/messages", saying("Hello"));
    expect((await ahead(ownPost)).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("refusesImages", () => {
  it.each([
    "HTTP 400: Invalid content type. image_url is only supported by certain models.",
    "HTTP 404: No endpoints found that support image input",
    "HTTP 400: Failed to deserialize: unknown variant `image_url`, expected `text`",
    "HTTP 400: At most 0 image(s) may be provided in one request.",
    "HTTP 400: llama is not a multimodal model",
    "HTTP 500: this model is missing data required for image input",
  ])("%s", (error) => expect(refusesImages(error)).toBe(true));
  it.each([
    "HTTP 400: image too large, only 5 MB supported",
    "HTTP 400: Invalid image: unsupported format",
    "HTTP 429: image model rate limit, supported plans",
    "HTTP 400: tools are not supported",
    undefined,
  ])("not: %s", (error) => expect(refusesImages(error)).toBe(false));
});

describe("openai mode", () => {
  it("streams a Chat Completions turn back as Anthropic SSE and substitutes the session model", async () => {
    process.env.LLM_GATEWAY_DEFAULT_MODEL = "gpt-x";
    const fetchSpy = vi.fn(async () => new Response(sse([
      '{"choices":[{"delta":{"content":"Checking"}}]}',
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_price","arguments":""}}]}}]}',
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"product\\":\\"blue mug\\"}"}}]}}]}',
      '{"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":7}}',
    ]), { status: 200, headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await post("/v1/messages", ANTHROPIC_REQ);
    delete process.env.LLM_GATEWAY_DEFAULT_MODEL;

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const events = res.text.split("\n\n").filter(Boolean).map((f) => /^event: (\S+)/.exec(f)![1]);
    expect(events[0]).toBe("message_start");
    expect(events).toContain("content_block_delta");
    expect(events.at(-2)).toBe("message_delta");
    expect(events.at(-1)).toBe("message_stop");
    expect(res.text).toContain('"stop_reason":"tool_use"');
    expect(res.text).toContain('"name":"get_price"');
    expect(res.text).toContain('"input_tokens":12');

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [URL | string, RequestInit];
    expect(String(url)).toBe("https://llm.example/v1/chat/completions");
    const sent = JSON.parse(String(init.body)) as { model: string; messages: unknown[]; tools: unknown[]; max_tokens: number };
    expect(sent.model).toBe("gpt-x");
    expect(sent.max_tokens).toBe(1024);
    expect(sent.tools).toHaveLength(1);
    expect(new Headers(init.headers as HeadersInit).get("authorization")).toBe("Bearer sk-test");
  });

  it("moves a model to the Responses API when a refusal names it, and remembers", async () => {
    const refusal = JSON.stringify({ error: { message: "On this model, function tools conflict with the default 'reasoning_effort' in Chat Completions. For reasoning across tool turns, check whether /v1/responses supports your model and settings." } });
    const fetchSpy = vi.fn(async (url: URL | string) => String(url).endsWith("/responses")
      ? new Response(sse([
        '{"type":"response.output_text.delta","delta":"Four euros."}',
        '{"type":"response.completed","response":{"status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2}}}',
      ]), { status: 200, headers: { "content-type": "text/event-stream" } })
      : new Response(refusal, { status: 400 }));
    vi.stubGlobal("fetch", fetchSpy);
    for (let i = 0; i < 2; i++) {
      const res = await post("/v1/messages", { ...ANTHROPIC_REQ, model: "gpt-new" });
      expect(res.status).toBe(200);
      expect(res.text).toContain("Four euros.");
    }
    expect(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v1/chat/completions", "/v1/responses", "/v1/responses"]);
  });

  it("answers a non-streaming call with one Messages response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(sse([
      '{"choices":[{"delta":{"content":"Four euros."},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}',
    ]), { status: 200 })));
    const res = await post("/v1/messages", { ...ANTHROPIC_REQ, model: "gpt-y", stream: false });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.text) as { content: unknown[]; stop_reason: string; model: string };
    expect(body.content).toEqual([{ type: "text", text: "Four euros." }]);
    expect(body.stop_reason).toBe("end_turn");
    expect(body.model).toBe("gpt-y");
  });

  it("surfaces a provider 401 as an Anthropic authentication_error with the same status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 })));
    const res = await post("/v1/messages", ANTHROPIC_REQ);
    expect(res.status).toBe(401);
    expect(JSON.parse(res.text)).toMatchObject({ type: "error", error: { type: "authentication_error" } });
  });

  it("estimates count_tokens and 404s other routes", async () => {
    const count = await post("/v1/messages/count_tokens", { messages: [{ role: "user", content: "x".repeat(400) }] });
    expect(count.status).toBe(200);
    expect(JSON.parse(count.text).input_tokens).toBeGreaterThan(90);
    const other = await post("/v1/complete", {});
    expect(other.status).toBe(404);
  });
});

describe("a small model that refuses a request", () => {
  const modelOf = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body).model;
  const refuse = (refused: string[]) => vi.fn(async (...args: unknown[]) => refused.includes(modelOf(args))
    ? new Response('{"error":{"message":"the prompt is longer than the context length"}}', { status: 400 })
    : new Response(sse(['{"choices":[{"delta":{"content":"Hi"}}]}', '{"choices":[{"delta":{},"finish_reason":"stop"}]}']), { status: 200, headers: { "content-type": "text/event-stream" } }));

  beforeEach(() => { process.env.LLM_GATEWAY_DEFAULT_MODEL = "main"; });
  afterEach(() => { delete process.env.LLM_GATEWAY_DEFAULT_MODEL; });

  it.each([true, false])("is replaced by the main model (stream: %s)", async (stream) => {
    const fetchSpy = refuse(["small"]);
    vi.stubGlobal("fetch", fetchSpy);
    const res = await post("/v1/messages", { ...ANTHROPIC_REQ, model: "small", stream });
    expect(res.status).toBe(200);
    expect(res.text).toContain("Hi");
    expect(fetchSpy.mock.calls.map(modelOf)).toEqual(["small", "main"]);
  });

  it("leaves the main model's own errors alone", async () => {
    const fetchSpy = refuse(["main"]);
    vi.stubGlobal("fetch", fetchSpy);
    expect((await post("/v1/messages", { ...ANTHROPIC_REQ, model: "main" })).status).toBe(400);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("config", () => {
  it("reads the mode, target and raw flag from env with per-mode defaults", () => {
    expect(configFromEnv({ LLM_GATEWAY_MODE: "ollama" })).toMatchObject({ mode: "ollama", target: "https://ollama.com", raw: false });
    expect(configFromEnv({ LLM_GATEWAY_MODE: "passthrough", LLM_GATEWAY_PASSTHROUGH_RAW: "1", LLM_GATEWAY_TARGET_URL: "https://api.anthropic.com" })).toMatchObject({ mode: "passthrough", raw: true });
    expect(configFromEnv({})).toMatchObject({ mode: "openai", target: "https://api.openai.com/v1", port: 11434 });
    expect(() => configFromEnv({ LLM_GATEWAY_MODE: "nope" })).toThrow(/LLM_GATEWAY_MODE/);
  });
});

describe("ollama passthrough body rewrites", () => {
  it("relocates images out of tool_result blocks", () => {
    const body = { messages: [{ role: "user", content: [
      { type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "shot" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "A" } }] },
    ] }] };
    expect(relocateToolResultImages(body)).toBe(true);
    const content = body.messages[0].content as Array<Record<string, unknown>>;
    expect(content[0].content).toMatch(/shot\n\[1 image\(s\)/);
    expect(content).toHaveLength(3);
    expect(content[2].type).toBe("image");
  });

  it("substitutes a claude-* model and leaves other bodies untouched", () => {
    process.env.LLM_GATEWAY_DEFAULT_MODEL = "qwen3";
    const out = JSON.parse(rewriteMessagesBody(Buffer.from(JSON.stringify({ model: "claude-haiku-4-5", messages: [] }))).toString());
    expect(out.model).toBe("qwen3");
    const same = Buffer.from("not json");
    expect(rewriteMessagesBody(same)).toBe(same);
    delete process.env.LLM_GATEWAY_DEFAULT_MODEL;
  });
});
