import { describe, it, expect } from "vitest";
import { Orchestrator } from "./orchestrator.js";

const GB = 1024 ** 3;

function budget(usage: Record<string, number>, cap = "8g") {
  let inFlight = 0;
  let maxInFlight = 0;
  const containers = [
    { id: "a", status: "running", labels: { "vonzio-user-id": "u1" } },
    { id: "b", status: "running", labels: { "vonzio-user-id": "u1" } },
    { id: "gone", status: "running", labels: { "vonzio-user-id": "u1" } },
    { id: "paused", status: "paused", labels: { "vonzio-user-id": "u1" } },
    ...("prepared" in usage ? [{ id: "prepared", status: "running", labels: { "vonzio-user-id": "u1" } }] : []),
    { id: "other", status: "running", labels: { "vonzio-user-id": "u2" } },
  ];
  const self = {
    deps: {
      config: { containerMemoryPerUserTotal: cap },
      containerManager: {
        listManagedContainers: async () => containers,
        getContainerMemoryUsage: async (id: string) => {
          maxInFlight = Math.max(maxInFlight, ++inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight--;
          if (!(id in usage)) throw new Error("no such container");
          return usage[id];
        },
      },
    },
    hostAvailableMemoryBytes: () => null,
    assertUserMemoryBudget: (Orchestrator.prototype as unknown as { assertUserMemoryBudget: unknown }).assertUserMemoryBudget,
    /** A workspace prepared for a chat not started yet: given back once. */
    reclaimPrepared: async () => {
      if (!("prepared" in usage)) return false;
      delete usage.prepared;
      containers.splice(containers.findIndex((c) => c.id === "prepared"), 1);
      return true;
    },
  };
  const check = (memory: string): Promise<void> =>
    (Orchestrator.prototype as unknown as {
      assertUserMemoryBudget(this: unknown, user: string, memory: string): Promise<void>;
    }).assertUserMemoryBudget.call(self, "u1", memory);
  return { check, maxInFlight: () => maxInFlight };
}

describe("per-user memory budget", () => {
  it("gives back an unused prepared workspace before refusing a new one", async () => {
    await expect(budget({ a: 3 * GB, b: 2 * GB, prepared: GB }, "7g").check("2g")).resolves.toBeUndefined();
    await expect(budget({ a: 3 * GB, b: 3 * GB, prepared: GB }, "7g").check("2g")).rejects.toThrow(/memory budget exceeded/);
  });

  it("reads the user's running workspaces in parallel", async () => {
    const b = budget({ a: GB, b: GB });
    await b.check("2g");
    expect(b.maxInFlight()).toBe(3);
  });

  it("counts only this user's running workspaces, and skips one that vanished", async () => {
    const b = budget({ a: 3 * GB, b: 3 * GB, paused: 50 * GB, other: 50 * GB });
    await expect(b.check("2g")).resolves.toBeUndefined();
    await expect(b.check("3g")).rejects.toThrow(/memory budget exceeded/);
  });
});
