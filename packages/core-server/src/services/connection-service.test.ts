import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema, type DB } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { ApiKeyService } from "./api-key-service.js";
import { ProfileService } from "./profile-service.js";
import { ConnectionService } from "./connection-service.js";

const ENCRYPTION_KEY = "a]3Kf9$mPqR7vXw2LnB5tYhJ8cDgE0sU";

describe("ConnectionService", () => {
  let handle: DB;
  let profiles: ProfileService;
  let keys: ApiKeyService;
  let updateChat: ReturnType<typeof vi.fn<(id: string, fields: object) => Promise<unknown>>>;
  let service: ConnectionService;
  let openai: string;
  let gemini: string;

  beforeEach(async () => {
    handle = await createTestDB();
    keys = new ApiKeyService(handle.db, ENCRYPTION_KEY);
    profiles = new ProfileService(handle.db, ENCRYPTION_KEY, keys);
    profiles.setDefaultModelResolver(async (id) => (id === openai ? "gpt-a" : "gemini-a"));
    updateChat = vi.fn(async (id: string, fields: object) => handle.db.update(schema.workspaces).set(fields).where(eq(schema.workspaces.session_id, id)));
    service = new ConnectionService(handle.db, profiles, keys, { updateChat });
    openai = (await keys.create({ name: "OpenAI", provider: "openai", api_key: "k1" }, "u")).id;
    gemini = (await keys.create({ name: "Gemini", provider: "openai", api_key: "k2", base_url: "https://generativelanguage.googleapis.com/v1beta/openai" }, "u")).id;
  });
  afterEach(async () => { await handle.close(); });

  const chat = (id: string, profile_id: string, model_override: string | null, api_key_id_override: string | null = null) =>
    handle.db.insert(schema.workspaces).values({
      session_id: id, profile_id, model_override, api_key_id_override, status: "expired",
      created_at: "2026-01-01", last_active_at: "2026-01-01", expires_at: "2026-01-01",
    } as typeof schema.workspaces.$inferInsert);

  it("makes the default agent when there is none", async () => {
    expect(await service.state("u")).toEqual({ agent: null, in_use: null, models: {} });
    const state = await service.use("u", "user", { key_id: gemini });
    expect(state).toMatchObject({ agent: { name: "default" }, in_use: gemini, models: { [gemini]: { model: "gemini-a", small_model: null } } });
  });

  it("brings back the models last used with a connection", async () => {
    await service.use("u", "user", { key_id: openai, model: "gpt-b", small_model: "gpt-small" });
    // Both are "openai" keys, but of two providers: the model must not carry over.
    const second = await service.use("u", "user", { key_id: gemini });
    expect(second!.models[gemini]).toEqual({ model: "gemini-a", small_model: null });
    const back = await service.use("u", "user", { key_id: openai });
    expect(back!.models[openai]).toEqual({ model: "gpt-b", small_model: "gpt-small" });
    expect((await service.use("u", "user", { key_id: openai, small_model: null }))!.models[openai]).toEqual({ model: "gpt-b", small_model: null });
  });

  it("changes only the default agent", async () => {
    await service.use("u", "user", { key_id: openai });
    const other = await profiles.create({ name: "other", provider: "openai", api_key_id: openai, model: "gpt-c" }, "u");
    await service.use("u", "user", { key_id: gemini });
    expect(await profiles.get(other.id)).toMatchObject({ api_key_id: openai, model: "gpt-c" });
  });

  it("refuses a key of someone else, and leaves managed agents alone", async () => {
    const theirs = (await keys.create({ name: "X", provider: "api_key", api_key: "k" }, "v")).id;
    expect(await service.use("u", "user", { key_id: theirs })).toBeNull();
    const managed = await profiles.create({ name: "org", provider: "openai", api_key_id: openai, model: "m" }, "u");
    const s = new ConnectionService(handle.db, profiles, keys, { managedAgentIds: async () => new Set([managed.id]) });
    const state = await s.use("u", "user", { key_id: gemini });
    expect(state!.agent!.id).not.toBe(managed.id);
    expect(await profiles.get(managed.id)).toMatchObject({ api_key_id: openai, model: "m" });
  });

  it("keeps a chat with its own model on the connection it came from", async () => {
    const { agent } = (await service.use("u", "user", { key_id: openai }))!;
    await chat("own", agent!.id, "gpt-c");
    await chat("plain", agent!.id, null);
    await service.use("u", "user", { key_id: openai, model: "gpt-b" });
    expect(updateChat).not.toHaveBeenCalled();
    await service.use("u", "user", { key_id: gemini });
    expect(updateChat.mock.calls).toEqual([["own", { api_key_id_override: openai }]]);
  });

  it("drops a chat's model when its connection was removed", async () => {
    const { agent } = (await service.use("u", "user", { key_id: openai }))!;
    await chat("own", agent!.id, "gpt-c");
    await keys.delete(openai);
    const state = await service.use("u", "user", { key_id: gemini });
    expect(state!.in_use).toBe(gemini);
    expect(state!.models[openai]).toBeUndefined();
    expect(updateChat.mock.calls).toEqual([["own", { model_override: null }]]);
  });
});
