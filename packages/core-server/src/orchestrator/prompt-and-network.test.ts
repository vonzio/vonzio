import { describe, it, expect, vi } from "vitest";
import { Orchestrator, addPromptSection, finishPrompt } from "./orchestrator.js";

type Proto = Record<string, (...args: unknown[]) => unknown>;
const proto = Orchestrator.prototype as unknown as Proto;

describe("agent instructions", () => {
  const build = (name: string, session: string, memory = "") => {
    const self = Object.assign(Object.create(Orchestrator.prototype), {
      systemPromptTemplate: null,
      log: { error: vi.fn(), warn: vi.fn() },
      deps: { config: { previewUrlTemplate: `https://{container_id}-{port}.example.com`, maxTurns: 50 } },
    });
    const prompt = proto.buildSystemPrompt.call(self, { session_id: session }, `${name}0123456789`, name, [], [], memory, 50, "") as string;
    return finishPrompt(addPromptSection(prompt, "\n\n## Agent section\nSame for every chat."));
  };

  it("start the same in every chat, up to the workspace's own details", () => {
    const a = build("aaaa", "s-1");
    const b = build("bbbb", "s-2");
    const end = a.indexOf("## This workspace");
    expect(end).toBeGreaterThan(a.length * 0.85);
    expect(a.slice(0, end)).toBe(b.slice(0, end));
    expect(a.indexOf("## Agent section")).toBeLessThan(end);
    expect(a.slice(end)).toContain("https://aaaa-{port}.example.com");
    expect(a.slice(end)).toContain("https://aaaa-8765.example.com/");
    expect(a).not.toMatch(/\{\{|\u0000/);
  });

  it("keep what a saved memory changes after the agent's sections", () => {
    const a = build("aaaa", "s-1", "## Agent Memory\n- likes tea");
    expect(a.indexOf("## Agent section")).toBeLessThan(a.indexOf("likes tea"));
  });

  it("keep dollar signs as they are written", () => {
    expect(build("aaaa", "s-1", "## Agent Memory\n- formulas in $$x$$, not $&")).toContain("- formulas in $$x$$, not $&");
  });

  it("get the sections at the end when a custom template has no place for them", () => {
    expect(finishPrompt(addPromptSection("Mine.", "\n\n## Extra"))).toBe("Mine.\n\n## Extra");
  });
});

describe("changing a workspace's VPN", () => {
  function setup(created: unknown, tunnel: string | null | Error) {
    const session = { user_id: "u1", profile_id: "p1", container_id: "c1" };
    const removed: string[] = [];
    const self = Object.assign(Object.create(Orchestrator.prototype), {
      preparing: new Map(),
      networks: new Map(created === undefined ? [] : [["c1", created]]),
      safeRemoveContainer: async (id: string) => { removed.push(id); },
      deps: {
        sessionRegistry: { get: () => session, clearContainer: vi.fn() },
        vpnTunnelProvider: () => ({
          resolveActiveTunnel: async () => {
            if (tunnel instanceof Error) throw tunnel;
            return tunnel ? { id: tunnel } : null;
          },
        }),
      },
    });
    const detach = (opts?: object) => proto.detachSessionContainer.call(self, "s1", "u1", opts) as Promise<boolean>;
    return { detach, removed };
  }
  const opts = { unlessSameNetwork: true };

  it.each([
    ["no tunnel before or after", { tunnelId: null }, null],
    ["the same tunnel", { tunnelId: "t1" }, "t1"],
    ["Docker access, which bypasses the VPN", "bypassed", "t1"],
  ])("keeps the container: %s", async (_, created, tunnel) => {
    const t = setup(created, tunnel);
    expect(await t.detach(opts)).toBe(true);
    expect(t.removed).toEqual([]);
  });

  it.each([
    ["a tunnel was added", { tunnelId: null }, "t1"],
    ["the tunnel was removed", { tunnelId: "t1" }, null],
    ["another tunnel", { tunnelId: "t1" }, "t2"],
    ["created before a restart", undefined, null],
    ["the choice can't be read", { tunnelId: null }, new Error("db")],
  ])("replaces it: %s", async (_, created, tunnel) => {
    const t = setup(created, tunnel);
    expect(await t.detach(opts)).toBe(true);
    expect(t.removed).toEqual(["c1"]);
  });

  it("always replaces it on an explicit restart", async () => {
    const t = setup({ tunnelId: null }, null);
    await t.detach();
    expect(t.removed).toEqual(["c1"]);
  });
});
