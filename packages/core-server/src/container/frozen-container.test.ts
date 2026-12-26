// Containers the runtime lost track of (Sysbox forgets them all when it
// restarts): Docker calls them running, but they are frozen for good.
import type Docker from "dockerode";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { DockerManager } from "./docker-manager.js";
import { wakeContainer } from "./ensure-running.js";

type Kind = "healthy" | "slow" | "sysbox" | "runc" | "gone";
const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

function fake(kind: Kind, state: { frozen?: boolean; dockerPaused?: boolean } = {}) {
  let { frozen = false, dockerPaused = false } = state;
  const lost = kind === "sysbox" || kind === "runc";
  const container = {
    inspect: async () => {
      if (kind === "gone") throw fail(404, "no such container");
      return { State: { Running: true, Paused: dockerPaused } };
    },
    pause: vi.fn(async () => {
      if (kind === "gone") throw fail(404, "no such container");
      if (!lost) { dockerPaused = true; return; }
      if (frozen) throw fail(500, "OCI runtime pause failed: container not running or created: paused");
      frozen = true;
      throw fail(500, "failed to notify pause to sysbox-mgr: not found in container table");
    }),
    unpause: vi.fn(async () => {
      if (lost) throw fail(500, "failed to notify resume to sysbox-mgr");
      dockerPaused = false;
    }),
    remove: vi.fn(async () => {}),
    exec: async () => ({
      start: async () => {
        const stream = new PassThrough();
        const text = Buffer.from("cannot exec in a paused container\n");
        const head = Buffer.alloc(8); head[0] = 1; head.writeUInt32BE(text.length, 4);
        if (frozen && kind === "runc") stream.end(Buffer.concat([head, text]));
        else if (kind === "healthy" || (lost && !frozen)) stream.end();
        return stream; // frozen under Sysbox, or slow: never answers
      },
      inspect: async () => ({ ExitCode: 0, Running: false }),
    }),
  };
  return { manager: new DockerManager({ getContainer: () => container } as unknown as Docker, "agent"), container };
}

describe("a container frozen for good", () => {
  it.each(["sysbox", "runc"] as const)("is found when pausing it fails, and reads as exited (%s)", async (kind) => {
    const { manager } = fake(kind);
    expect(await manager.getContainerStatus("c")).toBe("running");
    await expect(manager.pauseContainer("c")).rejects.toThrow("not found in container table");
    expect(await manager.isContainerFrozen("c")).toBe(true);
    expect(await manager.getContainerStatus("c")).toBe("exited");
    await manager.removeContainer("c", true);
    expect(await manager.getContainerStatus("c")).toBe("running"); // forgotten
  });

  it.each(["sysbox", "runc"] as const)("is found before a turn, after a server restart (%s)", async (kind) => {
    const { manager } = fake(kind, { frozen: true });
    expect(await wakeContainer(manager, "c")).toBe("running"); // no probe: an agent is open there
    expect(await wakeContainer(manager, "c", { probe: true })).toBe("exited");
  });

  it("is found when a paused one can't be resumed", async () => {
    const { manager } = fake("sysbox", { frozen: true, dockerPaused: true });
    expect(await wakeContainer(manager, "c")).toBe("exited");
  });
});

describe("a container that works", () => {
  it("is left alone when it answers", async () => {
    const { manager, container } = fake("healthy");
    expect(await wakeContainer(manager, "c", { probe: true })).toBe("running");
    expect(container.pause).not.toHaveBeenCalled();
  });

  it("is kept running when it is only slow to answer", async () => {
    const { manager } = fake("slow");
    expect(await wakeContainer(manager, "c", { probe: true })).toBe("running");
    expect(await manager.getContainerStatus("c")).toBe("running");
  });

  it("is resumed when it is paused", async () => {
    const { manager } = fake("healthy", { dockerPaused: true });
    expect(await wakeContainer(manager, "c")).toBe("running");
  });

  it("isn't given up when Docker can't be reached", async () => {
    const { manager, container } = fake("healthy", { dockerPaused: true });
    container.unpause.mockRejectedValue(new Error("connect ECONNREFUSED"));
    await expect(wakeContainer(manager, "c")).rejects.toThrow("ECONNREFUSED");
    expect(await manager.getContainerStatus("c")).toBe("paused");
  });

  it("isn't called frozen when it is gone", async () => {
    const { manager } = fake("gone");
    await expect(manager.pauseContainer("c")).rejects.toThrow("no such container");
    expect(await manager.isContainerFrozen("c").catch(() => "threw")).toBe(false);
  });
});
