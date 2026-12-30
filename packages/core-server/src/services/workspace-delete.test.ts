import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainerManager } from "@vonzio/shared";
import type { DB, DrizzleDB } from "../db/index.js";
import type { SessionRegistry } from "../container/session-registry.js";
import type { SessionPresenceRegistry } from "../lib/session-presence.js";
import { schema } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { WorkspaceService } from "./workspace-service.js";

describe("the messages of a deleted chat", () => {
  let handle: DB;
  beforeEach(async () => { handle = await createTestDB(); });
  afterEach(() => handle.close());

  it("lose their text and keep their usage", async () => {
    const at = new Date().toISOString();
    const task = {
      mode: "session" as const, status: "done" as const, profile_id: "p", created_at: at, prompt: "SECRET", error: "SECRET", claude_md: "SECRET",
      model: "m", output_schema: { x: "SECRET" },
      result: {
        text: "SECRET", structured_output: "SECRET", tool_calls: [{ tool: "Bash", input: "SECRET", output: "SECRET" }] as never,
        session_id: "s", input_tokens: 10, output_tokens: 5, cost_usd: 0.5, turns: 2,
      },
    };
    await handle.db.insert(schema.tasks).values([
      { ...task, id: "1", session_id: "s" }, { ...task, id: "2", session_id: "s", result: null }, { ...task, id: "3", session_id: "other" },
    ]);
    await handle.db.insert(schema.workspaces).values({
      session_id: "s", user_id: "u", profile_id: "p", status: "expired", last_active_at: at, created_at: at, expires_at: at,
    });
    await new WorkspaceService(
      handle.db, { get: () => null } as unknown as SessionRegistry,
      { removeNamedVolume: async () => {} } as unknown as ContainerManager, {} as SessionPresenceRegistry,
    ).delete("s");

    const rows = await handle.db.select().from(schema.tasks).orderBy(schema.tasks.id);
    expect(JSON.stringify(rows.slice(0, 2))).not.toContain("SECRET");
    expect(rows[0]).toMatchObject({ model: "m", created_at: at, result: { input_tokens: 10, output_tokens: 5, cost_usd: 0.5, turns: 2 } });
    expect(rows[1].result).toBeNull();
    expect(rows[2]).toMatchObject(JSON.parse(JSON.stringify(task)));
  });
});

describe("WorkspaceService.delete", () => {
  let steps: string[];
  let live: { container_id: string | null; volume_id: string | null } | null;
  let rows: { container_id: string | null; volume_id: string | null }[];
  let volumeError: Error | null;

  const service = () => new WorkspaceService(
    {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
      update: () => ({ set: () => ({ where: async () => { steps.push("task text"); } }) }),
      delete: (table: unknown) => ({
        where: async () => { steps.push(table === schema.documents ? "documents" : "row"); },
      }),
    } as unknown as DrizzleDB,
    { get: () => live, remove: () => { steps.push("registry"); } } as unknown as SessionRegistry,
    {
      removeContainer: async (id: string) => { steps.push(`container ${id}`); },
      removeNamedVolume: async (name: string) => {
        if (volumeError) throw volumeError;
        steps.push(name);
      },
    } as unknown as ContainerManager,
    {} as SessionPresenceRegistry,
    {
      stopSession: async () => { steps.push("stop"); },
      eventLog: { delete: (id) => { steps.push(`log ${id}`); } },
    },
  );

  beforeEach(() => {
    steps = [];
    live = { container_id: "c", volume_id: "s" };
    rows = [];
    volumeError = null;
  });

  it("stops the work first and drops the row last", async () => {
    expect(await service().delete("s")).toBe(true);
    expect(steps).toEqual([
      "stop", "container c", "vonzio-ws-s", "vonzio-sdk-s", "vonzio-dind-s", "log s", "documents", "task text", "registry", "row",
    ]);
  });

  it("erases an expired chat too, whose volumes are only in the database", async () => {
    live = null;
    rows = [{ container_id: null, volume_id: "v" }];
    expect(await service().delete("s")).toBe(true);
    expect(steps).toEqual(expect.arrayContaining(["vonzio-ws-v", "vonzio-sdk-v", "log s", "documents", "row"]));
  });

  it("touches nothing for an unknown chat", async () => {
    live = null;
    expect(await service().delete("s")).toBe(false);
    expect(steps).toEqual([]);
  });

  it("keeps the chat when its files can't be erased, to try again", async () => {
    vi.useFakeTimers();
    try {
      volumeError = new Error("Docker is not answering");
      const result = expect(service().delete("s")).rejects.toThrow("Docker is not answering");
      await vi.runAllTimersAsync();
      await result;
      expect(steps).toEqual(["stop", "container c"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
