import { describe, it, expect, vi, afterEach } from "vitest";
import { presetOf } from "@amenophis1er/byok";
import { CONNECTION_OPTIONS, connectionBaseUrl } from "@vonzio/shared";
import { modelPreferences } from "../lib/default-model.js";
import { assertTargetAllowed, connectionFor, describeFailure, completeText, fallbackModel, isPrivateEndpointAllowed, isModelServerAllowed, openAiRoot } from "./byok-connection.js";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("connectionFor", () => {
  it("maps each stored provider to a byok connection", () => {
    expect(connectionFor({ provider: "api_key", api_key: "k" })?.conn).toMatchObject({ kind: "anthropic", auth: "key" });
    expect(connectionFor({ provider: "claude_subscription", api_key: "sk-ant-oat01-x" })?.conn).toMatchObject({ kind: "anthropic", auth: "setup-token" });
    expect(connectionFor({ provider: "claude_subscription", api_key: "access-token" })?.conn).toMatchObject({ kind: "anthropic", auth: "oauth" });
    expect(connectionFor({ provider: "ollama", api_key: "k" })?.conn).toEqual({ kind: "openai-compatible", baseUrl: "https://ollama.com/v1" });
    expect(connectionFor({ provider: "openai", api_key: "k" })?.conn).toEqual({ kind: "openai-compatible", baseUrl: "https://api.openai.com/v1" });
    expect(connectionFor({ provider: "openai", api_key: "k", base_url: "https://openrouter.ai/api/v1/" })?.conn.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(connectionFor({ provider: "openai_subscription", api_key: "a.b.c" })?.conn).toMatchObject({ kind: "chatgpt" });
  });

  it("maps an OpenCode sign-in to OpenCode's API with the issuer and org", () => {
    expect(connectionFor({ provider: "opencode", api_key: "tok", account_id: "org_1" })).toEqual({
      family: "openai",
      credential: "tok",
      conn: { kind: "openai-compatible", baseUrl: "https://opencode.ai/inference/v1", auth: "oauth", issuer: "opencode", orgId: "org_1" },
    });
    expect(connectionFor({ provider: "opencode", api_key: "tok" })?.conn).not.toHaveProperty("orgId");
  });

  it("returns null without a secret", () => {
    expect(connectionFor({ provider: "ollama", api_key: null })).toBeNull();
  });
});

describe("providers of the connection list", () => {
  const listed = CONNECTION_OPTIONS.filter((o) => o.baseUrl);
  it.each(listed.map((o) => [o.id, o] as const))("%s has byok's address and protocol", (id, option) => {
    const url = connectionBaseUrl(option, { account_id: "acc", gateway_id: "gw" })!;
    const preset = presetOf(url)?.preset;
    expect(preset?.id).toBe(id);
    expect(openAiRoot(url)).toMatchObject({ baseUrl: url, ...(preset!.protocol ? { protocol: preset!.protocol } : {}) });
  });

  it("keeps OpenAI on Chat Completions, and other servers on /v1", () => {
    expect(openAiRoot(null)).toEqual({ baseUrl: "https://api.openai.com/v1" });
    expect(openAiRoot("https://api.openai.com")).toEqual({ baseUrl: "https://api.openai.com/v1" });
    expect(openAiRoot("http://192.168.1.20:11434")).toEqual({ baseUrl: "http://192.168.1.20:11434/v1" });
    // Saved before the list existed, without /v1.
    expect(openAiRoot("https://api.deepseek.com").baseUrl).toBe("https://api.deepseek.com/v1");
  });
});

describe("model servers on private addresses", () => {
  const key = { provider: "openai" as const, api_key: "none", base_url: "http://192.168.1.20:11434" };
  it("are refused with what to do, unless allowed", async () => {
    vi.stubEnv("MODEL_SERVER_ALLOWLIST", "");
    await expect(assertTargetAllowed(connectionFor(key)!, key)).rejects.toThrow(/add 192\.168\.1\.20:11434 to MODEL_SERVER_ALLOWLIST/);
    vi.stubEnv("MODEL_SERVER_ALLOWLIST", "other, 192.168.1.20:11434");
    await expect(assertTargetAllowed(connectionFor(key)!, key)).resolves.toBeUndefined();
  });

  it("match on the whole host and port", () => {
    const list = "a.lan,b.lan:80";
    expect(isModelServerAllowed(new URL("http://a.lan:9999/v1"), list)).toBe(true);
    expect(isModelServerAllowed(new URL("http://b.lan/v1"), list)).toBe(true);
    expect(isModelServerAllowed(new URL("http://b.lan:81/v1"), list)).toBe(false);
    expect(isModelServerAllowed(new URL("http://x.a.lan/v1"), list)).toBe(false);
  });
});

describe("describeFailure", () => {
  it("keeps the subscription guidance on 401/429", () => {
    expect(describeFailure("claude_subscription", new Error("HTTP 401: nope"))).toMatch(/setup-token/);
    expect(describeFailure("claude_subscription", new Error("HTTP 429: slow"))).toMatch(/subscription limit/i);
    expect(describeFailure("api_key", new Error("HTTP 401: nope"))).toBe("Invalid API key");
    expect(describeFailure("api_key", new Error("HTTP 403: nope"))).toMatch(/disabled/);
    expect(describeFailure("openai", new Error("HTTP 401: Incorrect API key"))).toBe("HTTP 401: Incorrect API key");
    expect(describeFailure("openai", new Error("EHOSTUNREACH"))).toBe("EHOSTUNREACH");
  });

  it("words OpenCode's free-tier 403 and an expired session", () => {
    expect(describeFailure("opencode", new Error("HTTP 403: Forbidden"))).toMatch(/free tier only works in OpenCode's own apps; a paid plan is needed/);
    expect(describeFailure("opencode", new Error("HTTP 401: Unauthorized"))).toMatch(/sign in with OpenCode again/);
  });
});

describe("completeText", () => {
  it("runs one Chat Completions turn and returns the text", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Blue "}}]}',
      'data: {"choices":[{"delta":{"content":"mug"},"finish_reason":"stop"}]}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const fetchSpy = vi.fn(async () => new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchSpy);
    const text = await completeText(
      { provider: "ollama", api_key: "k" },
      "qwen3",
      { system: "Be brief.", messages: [{ role: "user", content: "Title?" }], maxTokens: 64 },
    );
    expect(text).toBe("Blue mug");
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [URL | string, RequestInit];
    expect(String(url)).toBe("https://ollama.com/v1/chat/completions");
    const body = JSON.parse(String(init.body)) as { model: string; stream: boolean };
    expect(body.model).toBe("qwen3");
    expect(body.stream).toBe(true);
  });

  it("throws byok's error wording on a failed turn", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 })));
    await expect(
      completeText({ provider: "api_key", api_key: "k" }, "claude-haiku-4-5", { system: "", messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow(/401/);
  });
});

describe("isPrivateEndpointAllowed", () => {
  it("is for what the operator set or allowed", () => {
    vi.stubEnv("MODEL_SERVER_ALLOWLIST", "box.lan:8000");
    expect(isPrivateEndpointAllowed("box.lan:8000")).toBe(true);
    expect(isPrivateEndpointAllowed("box.lan:5432")).toBe(false);
    expect(isPrivateEndpointAllowed("ollama.com:443")).toBe(true);
    vi.unstubAllEnvs();
  });
});

describe("fallbackModel", () => {
  it.each([
    [{ provider: "ollama" }, "kimi-k3"],
    [{ provider: "openai" }, "openai's"],
    [{ provider: "openai", base_url: "https://api.openai.com" }, "openai's"],
    [{ provider: "openai", base_url: "http://192.168.1.20:11434" }, null],
  ])("%j", (key, expected) => {
    expect(fallbackModel(key)).toBe(expected === "openai's" ? modelPreferences("openai")[0] : expected);
  });

  it("is the provider's own suggestion for one byok knows", () => {
    expect(fallbackModel({ provider: "openai", base_url: "https://api.deepseek.com/v1" })).toBe(openAiRoot("https://api.deepseek.com/v1").defaultModel);
  });
});
