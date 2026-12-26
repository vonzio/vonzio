import { describe, expect, it, vi } from "vitest";
import type { ContainerManager } from "@vonzio/shared";
import { removeSessionVolumes } from "./session-volumes.js";

const dockerError = (statusCode: number) => Object.assign(new Error(`docker ${statusCode}`), { statusCode });
const managerWith = (removeNamedVolume: (name: string) => Promise<void>) =>
  ({ removeNamedVolume } as unknown as ContainerManager);

describe("removeSessionVolumes", () => {
  it("removes the volumes named by the session and by its volume id, once each", async () => {
    const remove = vi.fn(async () => {});
    await removeSessionVolumes(managerWith(remove), "s", "s", []);
    expect(remove.mock.calls.flat().sort()).toEqual(["vonzio-dind-s", "vonzio-sdk-s", "vonzio-ws-s"]);
    remove.mockClear();
    await removeSessionVolumes(managerWith(remove), "s", "v", []);
    expect(remove).toHaveBeenCalledTimes(6);
  });

  it("doesn't mind volumes that never existed", async () => {
    await expect(removeSessionVolumes(managerWith(async () => { throw dockerError(404); }), "s", null, [])).resolves.toBeUndefined();
  });

  it("waits for a container that is still letting go", async () => {
    let tries = 0;
    await removeSessionVolumes(managerWith(async (name) => {
      if (name === "vonzio-ws-s" && tries++ < 2) throw dockerError(409);
    }), "s", null, [1, 1]);
    expect(tries).toBe(3);
  });

  it("throws when one stays, after removing the others", async () => {
    const removed: string[] = [];
    await expect(removeSessionVolumes(managerWith(async (name) => {
      if (name === "vonzio-ws-s") throw dockerError(409);
      removed.push(name);
    }), "s", null, [1])).rejects.toThrow("docker 409");
    expect(removed).toHaveLength(2);
  });
});
