import type { ContainerManager } from "@vonzio/shared";
import { VOLUME_PREFIX_WORKSPACE, VOLUME_PREFIX_SDK, VOLUME_PREFIX_DOCKER } from "./session-registry.js";

const PREFIXES = [VOLUME_PREFIX_WORKSPACE, VOLUME_PREFIX_SDK, VOLUME_PREFIX_DOCKER];

/** A container that was just removed can hold its volumes a moment longer. */
const RETRY_DELAYS_MS = [250, 1000, 2000];

async function removeVolume(manager: ContainerManager, name: string, delays: number[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await manager.removeNamedVolume(name);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return;
      if (attempt >= delays.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/**
 * Remove every volume a session may own. They are named by its volume id, or by
 * its own id (a nested Docker cache without persistent files). A volume that
 * doesn't exist is fine; one that can't be removed throws, after trying the others.
 */
export async function removeSessionVolumes(
  manager: ContainerManager,
  sessionId: string,
  volumeId?: string | null,
  delays: number[] = RETRY_DELAYS_MS,
): Promise<void> {
  const ids = new Set([sessionId, volumeId || sessionId]);
  const names = [...ids].flatMap((id) => PREFIXES.map((prefix) => `${prefix}${id}`));
  const results = await Promise.allSettled(names.map((name) => removeVolume(manager, name, delays)));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}
