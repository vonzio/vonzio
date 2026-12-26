import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainerManager } from "@vonzio/shared";
import type { DrizzleDB } from "../db/index.js";
import type { SessionRegistry } from "../container/session-registry.js";
import type { SessionPresenceRegistry } from "../lib/session-presence.js";
import { schema } from "../db/index.js";
import { WorkspaceService } from "./workspace-service.js";

describe("WorkspaceService.delete", () => {
  let steps: string[];
  let live: { container_id: string | null; volume_id: string | null } | null;
  let rows: { container_id: string | null; volume_id: string | null }[];
  let volumeError: Error | null;

  const service = () => new WorkspaceService(
    {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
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
      "stop", "container c", "vonzio-ws-s", "vonzio-sdk-s", "vonzio-dind-s", "log s", "documents", "registry", "row",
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
