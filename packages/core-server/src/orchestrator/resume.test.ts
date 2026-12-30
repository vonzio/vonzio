import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import type { ContainerManager, Task } from "@vonzio/shared";
import { schema, type DB } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { SessionRegistry } from "../container/session-registry.js";
import { InMemoryTaskQueue } from "../queue/in-memory.js";
import { ConcurrencyLimiter } from "../rate-limit/concurrency-limiter.js";
import { SessionPresenceRegistry } from "../lib/session-presence.js";
import { WorkspaceProvisioner } from "../container/workspace.js";
import { ApiKeyService } from "../services/api-key-service.js";
import { DocumentService } from "../services/document-service.js";
import { GitProviderService } from "../services/git-provider-service.js";
import { ProfileService } from "../services/profile-service.js";
import { FsSkillStorage } from "../services/skill-storage.js";
import { SkillService } from "../services/skill-service.js";
import { SubagentService } from "../services/subagent-service.js";
import { ToolFileService } from "../services/tool-file-service.js";
import type { TaskPayload } from "./agent-comms.js";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.js";

const KEY = "a]3Kf9$mPqR7vXw2LnB5tYhJ8cDgE0sU";
const CHAT = "00000000-0000-0000-0000-000000000001";

// What a chat's agent is told when the server has restarted in between.
describe("a chat after a server restart", () => {
  let handle: DB;
  let containers: Map<string, string>;
  let payloads: TaskPayload[];
  let fails: string | null;
  /** The agent says nothing more until this settles. */
  let hangs: Promise<void> | null;
  let idleSeconds: number;
  let server: { orchestrator: Orchestrator; queue: InMemoryTaskQueue; registry: SessionRegistry };
  let profileId: string;
  let created: number;
  let turns: number;
  let whileAnswering: () => unknown;

  const manager = () => new Proxy({
    createContainer: async () => { const id = `ctr_${++created}`; containers.set(id, "created"); return id; },
    startContainer: async (id: string) => { containers.set(id, "running"); },
    removeContainer: async (id: string) => { containers.delete(id); },
    getContainerStatus: async (id: string) => containers.get(id) ?? "not_found",
    listManagedContainers: async () => [],
    async *execInContainer(_id: string, cmd: string[], stdin?: string) {
      if (!cmd.join(" ").includes("node /app/dist/index.js")) return;
      const payload = JSON.parse(stdin!) as TaskPayload;
      payloads.push(payload);
      yield JSON.stringify({ type: "init", session_id: payload.session_id ?? `agent_${payloads.length}` });
      yield JSON.stringify({ type: "tool_use", tool: "Bash", id: "1", input: { command: "ANSWER" } });
      yield JSON.stringify({ type: "tool_result", tool: "Bash", id: "1", input: { command: "ANSWER" }, output: "ANSWER" });
      whileAnswering();
      if (hangs) { await hangs; return; }
      if (fails) { yield JSON.stringify({ type: "error", error: fails }); return; }
      yield JSON.stringify({ type: "result", result: { text: "ANSWER", input_tokens: 1, output_tokens: 1, cost_usd: 0, turns: 1 } });
    },
  } as Partial<ContainerManager>, {
    get: (own, name) => (own as Record<string | symbol, unknown>)[name] ?? (name === "then" ? undefined : async () => undefined),
  }) as unknown as ContainerManager;

  async function start() {
    const m = manager();
    const registry = new SessionRegistry(
      { idleTtlSecs: 1800, sessionIdlePauseSecs: 0, maxLifetimeSecs: 86400, workstationIdlePauseSecs: 1800, workstationMaxLifetimeSecs: 604800, maxPaused: 10, volumeTtlDays: 7 },
      { onIdleExpiry: vi.fn(), onIdlePause: vi.fn(), onExpired: vi.fn() }, handle.db);
    await registry.loadFromDB(m);
    const queue = new InMemoryTaskQueue();
    const orchestrator = new Orchestrator({
      queue, containerManager: m, pool: { shutdown: async () => {} } as never, sessionRegistry: registry,
      workspace: new WorkspaceProvisioner(), concurrencyLimiter: new ConcurrencyLimiter(4),
      profileService: new ProfileService(handle.db, KEY, new ApiKeyService(handle.db, KEY)),
      toolFileService: new ToolFileService(handle.db, "/tmp/vonzio-test-tools"),
      skillService: new SkillService(handle.db, "/tmp/vonzio-test-skills", new FsSkillStorage("/tmp/vonzio-test-skills-data")),
      subagentService: new SubagentService(handle.db), documentService: new DocumentService(handle.db),
      gitProviderService: new GitProviderService(handle.db, KEY), sessionPresence: new SessionPresenceRegistry(),
      eventLog: { buildTranscript: () => "[User]: before\n[Assistant]: ok", append: () => {}, exists: () => true } as never,
      db: handle.db,
      config: {
        taskTimeoutSeconds: 300, taskIdleTimeoutSeconds: idleSeconds, maxTurns: 30, agentImage: "agent", containerCpuBatch: 1, containerCpuSession: 1,
        containerMemoryBatch: "1g", containerMemorySession: "1g", previewUrlTemplate: "http://localhost/{container_id}/{port}/",
      },
    } as OrchestratorDeps);
    orchestrator.start();
    server = { orchestrator, queue, registry };
  }
  const restart = async () => { await server.orchestrator.stop(); await start(); };

  /** Do the agent's chats have a volume of their own? */
  const keepsFiles = (yes: boolean) =>
    handle.db.update(schema.profiles).set({ persistent_sessions: yes }).where(eq(schema.profiles.id, profileId));

  async function say(prompt: string, chat = CHAT): Promise<TaskPayload> {
    const task = {
      id: `t${++turns}`, mode: "session", status: "queued", prompt, session_id: chat, profile_id: profileId,
      model: "claude-sonnet-5-6", priority: "normal", created_at: new Date().toISOString(), attempt: 1,
    } as Task;
    await handle.db.insert(schema.tasks).values(task as never);
    const over = new Promise<void>((resolve) => {
      for (const event of ["task:done", "task:failed", "task:cancelled"]) server.orchestrator.on(event as "task:done", (id: string) => { if (id === task.id) resolve(); });
    });
    await server.queue.enqueue(task);
    await over;
    return payloads.at(-1)!;
  }

  beforeEach(async () => {
    handle = await createTestDB();
    containers = new Map(); payloads = []; fails = null; created = 0; turns = 0; whileAnswering = () => {}; hangs = null; idleSeconds = 0;
    const keys = new ApiKeyService(handle.db, KEY);
    const key = await keys.create({ name: "k", provider: "api_key", api_key: "sk-ant-test" }, "u");
    profileId = (await new ProfileService(handle.db, KEY, keys).create({ name: "p", api_key_id: key.id }, "u")).id;
    await keepsFiles(false);
    await start();
  });
  afterEach(async () => {
    await server.orchestrator.stop();
    await handle.close();
  });

  it("goes on from the agent's own record", async () => {
    expect((await say("hi")).resume).toBe(false);
    expect(await say("again")).toMatchObject({ resume: true, session_id: "agent_1", prompt: "again" });
    await restart();
    expect(await say("still there?")).toMatchObject({ resume: true, session_id: "agent_1", prompt: "still there?" });
  });

  it("is given the conversation when its container is gone, and the record with it", async () => {
    await say("hi");
    containers.clear();
    await restart();
    const told = await say("still there?");
    expect(told.resume).toBe(false);
    expect(told.prompt).toContain("[User]: before");
    expect(await say("and now?")).toMatchObject({ resume: true, session_id: "agent_2", prompt: "and now?" });
  });

  it("goes on in a new container when the record is on the chat's volume", async () => {
    await keepsFiles(true);
    await say("hi");
    containers.clear();
    await restart();
    expect(await say("still there?")).toMatchObject({ resume: true, session_id: "agent_1", prompt: "still there?" });
  });

  it("does not bring back the text of a chat deleted while it was answering", async () => {
    for (const how of ["done", "failed"]) {
      if (how === "failed") fails = "ANSWER";
      const deleted = `00000000-0000-0000-0000-00000000000${how === "done" ? 2 : 3}`;
      whileAnswering = () => server.orchestrator.stopDeletedSession(deleted);
      await say("hi", deleted);
      // The turn itself ends after the chat's work was stopped.
      await new Promise((r) => setTimeout(r, 300));
      const [row] = await handle.db.select().from(schema.tasks).where(eq(schema.tasks.session_id, deleted));
      expect(JSON.stringify([row.result, row.error])).not.toContain("ANSWER");
      if (how === "done") expect(row.result).toMatchObject({ turns: expect.any(Number), cost_usd: 0, text: "", tool_calls: [] });
    }
  });

  it("does not go back to a record that may have expired with its volume", async () => {
    await keepsFiles(true);
    await say("hi");
    await server.registry.remove(CHAT);
    await server.registry.resurrect(CHAT, "u");
    await restart();
    const told = await say("still there?");
    expect(told.resume).toBe(false);
    expect(told.prompt).toContain("[User]: before");
  });

  it("says why it stopped a turn, and goes on from there", async () => {
    idleSeconds = 1;
    await restart();
    let over = () => {};
    hangs = new Promise((resolve) => { over = resolve; });
    // Stopping kills the agent, which ends its output.
    setTimeout(over, 1500);
    const failed = new Promise<unknown[]>((resolve) => { server.orchestrator.on("task:failed", (...args) => resolve(args)); });
    await say("hi");
    hangs = null;
    const [id, , error, stop] = await failed;
    expect(error).toBe("Stopped after 1 second without activity. Your files are kept.");
    expect(stop).toEqual({ reason: "inactive", seconds: 1 });
    const [row] = await handle.db.select().from(schema.tasks).where(eq(schema.tasks.id, id as string));
    expect(row).toMatchObject({ status: "failed", error, result: { stopped: stop } });
    expect(await say("continue")).toMatchObject({ resume: true, session_id: "agent_1", prompt: "continue" });
  });

  it("takes the agent's own time limit over the server's", async () => {
    await handle.db.update(schema.profiles).set({ turn_timeout_seconds: 1 }).where(eq(schema.profiles.id, profileId));
    hangs = new Promise((resolve) => { setTimeout(resolve, 1500); });
    const failed = new Promise<unknown[]>((resolve) => { server.orchestrator.on("task:failed", (...args) => resolve(args)); });
    const told = await say("hi");
    expect((await failed)[3]).toEqual({ reason: "time_limit", seconds: 1 });
    expect(told.system_prompt).toContain("A turn is stopped after 1 second in all.");
  });

  it("does not go back to a record that failed", async () => {
    await say("hi");
    fails = "400 does not support image input";
    await say("look at this");
    fails = null;
    await restart();
    const told = await say("still there?");
    expect(told.resume).toBe(false);
    expect(told.prompt).toContain("[User]: before");
  });
});
