import type { ContainerManager } from "@vonzio/shared";
import type { SessionRegistry } from "./session-registry.js";

/**
 * Unpause a container if the idle sweep paused it (issue #333). Call before
 * any exec/copy/proxy that reaches a session container OUTSIDE an active turn
 * (Files panel, terminal, ports, previews) — docker exec against a paused
 * container 409s, and a proxied HTTP request to one hangs.
 *
 * When a registry is provided, an unpause also syncs it: updateActivity flips
 * the session back to "active" and refreshes last_active_at. Without that,
 * the registry still says "paused" with a stale clock and the sweeper would
 * tear the (now running, in-use) container down at the original idle TTL.
 *
 * Deliberately does nothing for other states: "exited"/"not_found" keep their
 * existing error paths, which produce clearer messages than anything generic
 * we could throw here.
 */
export async function ensureContainerRunning(
  // Structural minimum so routes that only hold a Pick<> of the manager
  // (e.g. workspaces.ts) can still call this.
  containerManager: Pick<ContainerManager, "getContainerStatus" | "unpauseContainer">,
  containerId: string,
  sessionRegistry?: SessionRegistry,
): Promise<void> {
  const status = await containerManager
    .getContainerStatus(containerId)
    .catch(() => null);
  if (status === "paused") {
    await containerManager.unpauseContainer(containerId);
    if (sessionRegistry) {
      const ws = sessionRegistry.getByContainer(containerId);
      if (ws) await sessionRegistry.updateActivity(ws.session_id);
    }
  }
}

/**
 * Get a session's container ready for a turn: resume it if it is paused, and
 * tell whether it can be used. Anything but "running" means it must be
 * replaced, including one that can't be resumed any more.
 *
 * `probe` also checks one that Docker calls running, by running a command in
 * it. Skip it when an agent is already open there.
 */
export async function wakeContainer(
  containerManager: Pick<ContainerManager, "getContainerStatus" | "unpauseContainer" | "isContainerFrozen">,
  containerId: string,
  { probe = false } = {},
): Promise<"running" | "exited" | "not_found"> {
  const status = await containerManager.getContainerStatus(containerId);
  if (status === "running") {
    return probe && await containerManager.isContainerFrozen?.(containerId) ? "exited" : "running";
  }
  if (status !== "paused") return status;
  try {
    await containerManager.unpauseContainer(containerId);
    return "running";
  } catch (err) {
    const after = await containerManager.getContainerStatus(containerId);
    if (after === "paused") throw err;
    return after;
  }
}
