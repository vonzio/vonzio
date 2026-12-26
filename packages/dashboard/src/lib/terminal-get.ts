/** `vz get` in a terminal prints this OSC: get ; f|d ; base64(absolute path). */
export const VZ_OSC = 7337;

export interface GetRequest {
  path: string;
  name: string;
  folder: boolean;
}

/** Null when it isn't a request for a file of the workspace. Any program in the
 *  container can print one, so the user is always asked. */
export function parseGet(data: string): GetRequest | null {
  const m = /^get;([fd]);([A-Za-z0-9+/=]{1,8192})$/.exec(data);
  if (!m) return null;
  let path: string;
  try {
    path = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  // No control or direction characters: the name shown is the name saved.
  if (/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(path)) return null;
  if (path !== "/workspace" && !path.startsWith("/workspace/")) return null;
  if (path.split("/").includes("..")) return null;
  return { path, name: path.slice(path.lastIndexOf("/") + 1), folder: m[1] === "d" };
}
