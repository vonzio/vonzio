import { describe, it, expect } from "vitest";
import { foldVersions, keyLabel, modelName, recentModels, searchModels, type ModelChoice } from "./model-list.js";
import type { KeyModelGroup } from "../api/client.js";

const group = (key_id: string, key_name: string, provider: string, ids: string[]): KeyModelGroup => ({
  key_id, key_name, provider, models: ids.map((id) => ({ id, display_name: null, provider: "openai" as const })),
});
const openai = group("k1", "Work", "openai", ["gpt-4.1", "gpt-4.1-2025-04-14", "gpt-4.1-mini", "gpt-4o-2024-08-06"]);
const local = group("k2", "My gateway", "openai", ["qwen4", "qwen4:latest", "gpt-oss"]);
const ollama = group("k3", "Ollama Cloud", "ollama", ["glm-5.4", "gpt-oss"]);
const all = [openai, local, ollama];
const names = (c: ModelChoice[]) => c.map((x) => `${x.group.key_id}/${x.model.id}`);

describe("foldVersions", () => {
  it("folds a version only when its model is listed", () => {
    const ids = ["gpt-4.1", "gpt-4.1-2025-04-14", "gpt-4o-2024-08-06", "gpt-4", "gpt-4-0613", "gpt-4-9999", "claude-x", "claude-x-20251001", "qwen4", "qwen4:latest", "bolt:latest"];
    const { main, versions } = foldVersions(group("k", "K", "openai", ids).models);
    expect(versions.map((m) => m.id)).toEqual(["gpt-4.1-2025-04-14", "gpt-4-0613", "claude-x-20251001", "qwen4:latest"]);
    expect(main).toHaveLength(ids.length - 4);
  });
});

describe("recentModels", () => {
  const profiles = [{ id: "p", model: "qwen4", api_key_id: "k2" }];
  const chat = (last_active_at: string, model_override: string | null, api_key_id_override: string | null, last_run_model: string | null = null) =>
    ({ last_active_at, profile_id: "p", model_override, api_key_id_override, last_run_model });

  it("puts the current model first, then what the latest chats used, once each", () => {
    const chats = [chat("1", "gpt-4.1", "k1"), chat("4", "glm-5.4", "k3"), chat("3", "qwen4:latest", "k2"), chat("2", null, null), chat("5", "gone", "k3"), chat("6", "gpt-oss", "deleted-key")];
    expect(names(recentModels(all, { model: "qwen4", keyId: "k2" }, chats, profiles))).toEqual(["k2/qwen4", "k3/glm-5.4", "k1/gpt-4.1"]);
    expect(names(recentModels(all, { model: "qwen4", keyId: "k2" }, chats, profiles, 2))).toHaveLength(2);
  });

  it("keeps the same model on two keys apart", () => {
    expect(names(recentModels(all, { model: null, keyId: null }, [chat("2", "gpt-oss", "k2"), chat("1", "gpt-oss", "k3")], profiles))).toEqual(["k2/gpt-oss", "k3/gpt-oss"]);
  });
});

describe("searchModels", () => {
  it("finds a key's models by its name, and narrows them down", () => {
    expect(names(searchModels(all, "gateway"))).toEqual(["k2/qwen4", "k2/gpt-oss", "k2/qwen4:latest"]);
    expect(names(searchModels(all, " Work  mini "))).toEqual(["k1/gpt-4.1-mini"]);
  });

  it("puts model names before key names, and versions last", () => {
    expect(names(searchModels([group("a", "gpt box", "openai", ["other"]), openai], "gpt"))).toEqual(["k1/gpt-4.1", "k1/gpt-4.1-mini", "k1/gpt-4o-2024-08-06", "k1/gpt-4.1-2025-04-14", "a/other"]);
  });

  it("falls back to the provider only when no name matches", () => {
    expect(names(searchModels(all, "openai"))).toHaveLength(7);
    expect(names(searchModels([...all, group("k4", "OpenAI", "openai", ["o9"])], "openai"))).toEqual(["k4/o9"]);
    expect(searchModels(all, "nothing")).toEqual([]);
  });
});

it("modelName drops :latest unless it tells two models apart", () => {
  const g = group("k", "K", "openai", ["qwen4", "qwen4:latest", "bolt:latest"]);
  expect(g.models.map((model) => modelName({ model, group: g }))).toEqual(["qwen4", "qwen4:latest", "bolt"]);
});

it("keyLabel adds the provider only to tell two keys apart", () => {
  const twin = group("k5", "work", "ollama", []);
  expect(keyLabel(openai, all)).toBe("Work");
  expect(keyLabel(twin, [...all, twin])).toBe("work · Ollama Cloud");
});
