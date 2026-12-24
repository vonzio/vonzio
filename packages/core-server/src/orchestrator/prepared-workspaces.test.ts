import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile, Workspace } from "@vonzio/shared";
import { PreparedWorkspaces } from "./prepared-workspaces.js";

function setup(max = 5) {
  const registry = {
    registerPrepared: vi.fn((session_id: string) => ({ session_id }) as Workspace),
    adoptPrepared: vi.fn(async (session_id: string) => ({ session_id }) as Workspace),
  };
  const orchestrator = { prepareWorkspace: vi.fn(async () => {}), discardPrepared: vi.fn(async () => {}) };
  const prepared = new PreparedWorkspaces(registry, orchestrator, { max, ttlMs: 1000 }, { info() {}, warn() {} });
  const ask = (over: Partial<Parameters<PreparedWorkspaces["prepare"]>[0]> = {}, agent = "a") =>
    prepared.prepare({ connectionId: "c1", userId: "u1", orgId: null, profile: { id: agent } as Profile, model: null, apiKeyId: null, ...over });
  return { registry, orchestrator, prepared, ask };
}

describe("prepared workspaces", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("hands the workspace to the chat that starts, once", async () => {
    const t = setup();
    const id = t.ask();
    expect(await t.prepared.take("c1", "u1", "a")).toBe(id);
    expect(await t.prepared.take("c1", "u1", "a")).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.orchestrator.discardPrepared).not.toHaveBeenCalled();
  });

  it("never gives it to another user, connection or agent", async () => {
    const t = setup();
    t.ask();
    expect(await t.prepared.take("c1", "u2", "a")).toBeNull();
    expect(await t.prepared.take("c2", "u1", "a")).toBeNull();
    expect(await t.prepared.take("c1", "u1", "b")).toBeNull();
  });

  it("repeating the request keeps it alive; silence removes it", async () => {
    const t = setup();
    const id = t.ask();
    await vi.advanceTimersByTimeAsync(800);
    expect(t.ask()).toBeNull();
    await vi.advanceTimersByTimeAsync(800);
    expect(t.orchestrator.discardPrepared).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(t.orchestrator.discardPrepared).toHaveBeenCalledWith(id);
    expect(t.orchestrator.prepareWorkspace).toHaveBeenCalledTimes(1);
  });

  it("starts over when the agent or the model changes", () => {
    const t = setup();
    const first = t.ask();
    const second = t.ask({ model: "m2" });
    expect(t.orchestrator.discardPrepared).toHaveBeenCalledWith(first);
    expect(second).not.toBe(first);
    t.ask({}, "b");
    expect(t.orchestrator.discardPrepared).toHaveBeenCalledWith(second);
  });

  it("removes it when the browser leaves or the server stops", async () => {
    const t = setup();
    const id = t.ask();
    t.prepared.connectionClosed("other");
    expect(t.orchestrator.discardPrepared).not.toHaveBeenCalled();
    t.prepared.connectionClosed("c1");
    expect(t.orchestrator.discardPrepared).toHaveBeenCalledWith(id);
    const again = t.ask();
    await t.prepared.discardAll();
    expect(t.orchestrator.discardPrepared).toHaveBeenLastCalledWith(again);
  });

  it("removes it when preparing fails, and the chat starts normally", async () => {
    const t = setup();
    t.orchestrator.prepareWorkspace.mockRejectedValueOnce(new Error("no memory"));
    const id = t.ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.orchestrator.discardPrepared).toHaveBeenCalledWith(id);
    expect(await t.prepared.take("c1", "u1", "a")).toBeNull();
  });

  it("gives its memory back only once it is ready", async () => {
    const t = setup();
    let done!: () => void;
    t.orchestrator.prepareWorkspace.mockReturnValueOnce(new Promise<void>((r) => { done = r; }));
    t.ask();
    expect(await t.prepared.reclaim("u1")).toBe(false);
    done();
    await vi.advanceTimersByTimeAsync(0);
    expect(await t.prepared.reclaim("u1")).toBe(true);
    expect(await t.prepared.reclaim("u1")).toBe(false);
  });

  it("respects the server's limit, and 0 turns it off", () => {
    const t = setup(1);
    t.ask();
    expect(t.ask({ userId: "u2" })).toBeNull();
    expect(setup(0).ask()).toBeNull();
  });
});
