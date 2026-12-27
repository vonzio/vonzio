import { describe, expect, it } from "vitest";
import type { ProfileModel, UserAnthropicKey } from "../api/client.js";
import { addFields, connectionOption, modelLabel, modelOptions, newConnection, nextInUse, providerName } from "./connections.js";

const model = (id: string, display_name: string | null = null): ProfileModel => ({ id, display_name, provider: "openai" });
const key = (id: string, user_id: string | null, allowed_user_ids: string[] = []) => ({ id, user_id, allowed_user_ids, name: id, provider: "openai", created_at: "" }) as UserAnthropicKey;

describe("add form", () => {
  it("asks only for what a provider needs", () => {
    expect(addFields(connectionOption("claude"))).toEqual([]);
    expect(addFields(connectionOption("gemini")).map((f) => f.label)).toEqual(["API key"]);
    expect(addFields(connectionOption("cloudflare-ai-gateway")).map((f) => f.label)).toEqual(["Account ID", "Gateway ID", "API key"]);
    expect(addFields(connectionOption("ollama-local")).map((f) => f.label)).toEqual(["Address"]);
  });

  it("builds what is saved, or says what is missing", () => {
    expect(newConnection(connectionOption("cloudflare-ai-gateway"), { account_id: "a", key: "k" })).toEqual({ error: "Gateway ID is missing." });
    expect(newConnection(connectionOption("cloudflare-ai-gateway"), { account_id: " a ", gateway_id: "g/x", key: " k " })).toEqual({
      body: { name: "Cloudflare AI Gateway", provider: "openai", api_key: "k", base_url: "https://gateway.ai.cloudflare.com/v1/a/g%2Fx/compat" },
    });
    expect(newConnection(connectionOption("ollama-local"), { address: "192.168.1.20:11434" })).toEqual({ body: { name: "Ollama", provider: "openai", base_url: "http://192.168.1.20:11434" } });
    expect(newConnection(connectionOption("custom"), { address: "http://" })).toEqual({ error: "This address isn't valid." });
    expect(newConnection(connectionOption("openai"), { key: "sk-“x”" })).toHaveProperty("error");
  });
});

describe("list", () => {
  it("names the provider of a stored key", () => {
    expect(providerName({ provider: "openai", base_url: null })).toBe("OpenAI");
    expect(providerName({ provider: "openai", base_url: "https://api.deepseek.com" })).toBe("DeepSeek");
    expect(providerName({ provider: "openai", base_url: "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1/" })).toBe("Cloudflare Workers AI");
    expect(providerName({ provider: "openai", base_url: "http://10.0.0.2:8000" })).toBe("OpenAI-compatible server");
    expect(providerName({ provider: "claude_subscription" })).toMatch(/Claude/);
  });

  it("lists a model once, keeping the chosen one", () => {
    const models = [model("qwen4"), model("qwen4:latest"), model("gemma:latest"), model("gpt-x"), model("gpt-x-2026-01-02")];
    expect(modelOptions(models, null).map((o) => o.label)).toEqual(["qwen4", "gemma", "gpt-x"]);
    expect(modelOptions(models, "gpt-x-2026-01-02").map((o) => o.value)).toContain("gpt-x-2026-01-02");
    expect(modelOptions([], "gone")).toEqual([{ value: "gone", label: "gone" }]);
    expect(modelLabel("claude-opus", [model("claude-opus", "Claude Opus")])).toBe("Claude Opus");
  });

  it("hands over to one's own connection first, never to someone else's", () => {
    const keys = [key("a", "me"), key("team", null), key("b", "me"), key("shared", "x", ["me"]), key("theirs", "x")];
    expect(nextInUse(keys, "a", "me")?.id).toBe("b");
    expect(nextInUse([keys[0], keys[4]], "a", "me")).toBeUndefined();
    expect(nextInUse([keys[0], keys[4], keys[3]], "a", "me")?.id).toBe("shared");
  });
});
