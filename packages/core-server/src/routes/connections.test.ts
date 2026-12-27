/** Saving, checking and choosing connections over HTTP. */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { ajvOptions, registerSchemas } from "../openapi/index.js";
import { ApiKeyService } from "../services/api-key-service.js";
import { ConnectionService } from "../services/connection-service.js";
import { ProfileService } from "../services/profile-service.js";
import { connectionRoutes } from "./connections.js";
import { userResourceRoutes, type UserResourceRoutesOptions } from "./user-resources.js";

const ENCRYPTION_KEY = "a]3Kf9$mPqR7vXw2LnB5tYhJ8cDgE0sU";

describe("connection routes", () => {
  let handle: DB;
  let keys: ApiKeyService;
  let app: FastifyInstance;
  let upstream: ReturnType<typeof vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>>;

  beforeEach(async () => {
    handle = await createTestDB();
    keys = new ApiKeyService(handle.db, ENCRYPTION_KEY);
    const profileService = new ProfileService(handle.db, ENCRYPTION_KEY, keys);
    const connectionService = new ConnectionService(handle.db, profileService, keys);
    app = Fastify({ ajv: ajvOptions });
    registerSchemas(app);
    app.addHook("onRequest", async (request) => { request.user = { id: String(request.headers["x-user"] ?? "me"), role: "user" } as typeof request.user; });
    app.register(userResourceRoutes, { db: handle.db, apiKeyService: keys, connectionService, profileService, encryptionKey: ENCRYPTION_KEY, documentService: { maxDocumentBytes: 1 } } as unknown as UserResourceRoutesOptions);
    app.register(connectionRoutes, { connectionService });
    vi.stubEnv("MODEL_SERVER_ALLOWLIST", "box.lan");
    upstream = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "m" }] }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", upstream);
  });
  afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await app.close(); await handle.close(); });

  const save = (payload: object) => app.inject({ method: "POST", url: "/v1/anthropic-keys", payload: { name: "n", provider: "openai", ...payload } });

  it("saves a server without a key, and puts it to use", async () => {
    const res = await save({ base_url: "http://box.lan:11434" });
    expect(res.statusCode).toBe(201);
    const id = res.json().id as string;
    expect((await keys.getWithSecrets(id))!.api_key).toBe("none");
    expect((await app.inject("/v1/connections")).json()).toMatchObject({ in_use: id, agent: { name: "default" } });
  });

  it("refuses an own server that doesn't answer, unless told to save it unchecked", async () => {
    upstream.mockRejectedValue(new TypeError("fetch failed"));
    expect((await save({ base_url: "http://box.lan:1" })).statusCode).toBe(400);
    expect((await save({ base_url: "http://box.lan:1", unchecked: true })).statusCode).toBe(201);
  });

  it("holds the private address rule when saving unchecked, and when editing", async () => {
    const refused = await save({ base_url: "http://192.168.1.9:8000", unchecked: true });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain("add 192.168.1.9:8000 to MODEL_SERVER_ALLOWLIST");
    const { id } = (await save({ api_key: "k" })).json();
    const edit = (payload: object) => app.inject({ method: "PATCH", url: `/v1/anthropic-keys/${id}`, payload });
    expect((await edit({ base_url: "http://192.168.1.9:8000" })).statusCode).toBe(400);
    expect((await edit({ base_url: "http://box.lan:11434" })).statusCode).toBe(200);
    expect((await edit({ name: "renamed" })).statusCode).toBe(200);
  });

  it("keeps an Ollama sign-in asked for twice as one connection", async () => {
    const { auth_id } = (await app.inject({ method: "POST", url: "/v1/anthropic-keys/ollama/start" })).json();
    upstream.mockImplementation(async () => new Response(JSON.stringify({ ID: "7b0c", Name: "amen" })));
    const poll = () => app.inject({ method: "POST", url: "/v1/anthropic-keys/ollama/poll", payload: { auth_id } });
    const [[first, twin], again] = [await Promise.all([poll(), poll()]), await poll()];
    expect(twin.json().key.id).toBe(first.json().key.id);
    expect(first.statusCode).toBe(201);
    expect(again.json().key.id).toBe(first.json().key.id);
    expect(await keys.list("me")).toHaveLength(1);
  });

  it("removes a sign-in it can't read", async () => {
    const { id } = await keys.create({ name: "o", provider: "ollama", api_key: "ollama-device-key:broken" }, "me");
    expect((await app.inject({ method: "DELETE", url: `/v1/anthropic-keys/${id}` })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 20)); // an unhandled rejection would fail the run
  });

  it("never sends someone's shared key to another address", async () => {
    const shared = await keys.create({ name: "s", provider: "openai", api_key: "sk-secret", base_url: "http://box.lan", allowed_user_ids: ["me"] }, "owner");
    await app.inject({ method: "POST", url: "/v1/anthropic-keys/validate", payload: { id: shared.id, provider: "openai", base_url: "https://93.184.216.34" } });
    expect(upstream.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual(["box.lan"]);
  });

  it("404s a connection the person can't use, and 400s a request without one", async () => {
    const theirs = await keys.create({ name: "x", provider: "openai", api_key: "k" }, "owner");
    const put = (payload: object) => app.inject({ method: "PUT", url: "/v1/connections/in-use", payload });
    expect((await put({ key_id: theirs.id })).statusCode).toBe(404);
    expect((await put({})).statusCode).toBe(400);
  });
});
