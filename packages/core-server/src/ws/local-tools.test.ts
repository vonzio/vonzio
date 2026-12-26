import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { ConnectionManager } from "./connection.js";
import { setupWsHandler, type WsHandlerOptions } from "./handler.js";

/** One client connected to the handler, on a server that can or can't run tools on its machine. */
function connect(supportsLocalTools: boolean) {
  let onConnect!: (socket: unknown, request: unknown) => void;
  const session = { session_id: "s1", user_id: "u1", profile_id: "p1", status: "active", container_id: "c1" };
  const setLocalExec = vi.fn();
  setupWsHandler({ get: (_path: string, _opts: unknown, handler: typeof onConnect) => { onConnect = handler; } } as never, {
    connectionManager: new ConnectionManager(),
    orchestrator: Object.assign(new EventEmitter(), { supportsLocalTools }),
    sessionRegistry: { register: async () => session, resurrect: async () => session, get: () => session, setLocalExec, updateActivity: () => {} },
    profileService: { list: async () => [{ id: "p1" }], get: async () => ({ id: "p1" }) },
    eventLog: { append: () => {}, read: () => [] },
    imageRewriterService: { forSession: async () => null },
    containerManager: { getContainerName: async () => "c1" },
  } as unknown as WsHandlerOptions);
  const socket = Object.assign(new EventEmitter(), { readyState: 1, sent: [] as Array<Record<string, unknown>>, send(d: string) { this.sent.push(JSON.parse(d)); }, ping() {}, close() {} });
  onConnect(socket, { user: { id: "u1", role: "user" } });
  return { setLocalExec, ask: async (msg: object) => { socket.emit("message", Buffer.from(JSON.stringify(msg))); await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0)); return socket.sent[0]; } };
}

const LOCAL = { capabilities: ["local-exec"], local_root: "/home/me/project" };

describe("vonzio chat --local", () => {
  it("is refused with the reason when agents can't reach this server", async () => {
    for (const msg of [{ type: "session.start", profile_id: "p1", ...LOCAL }, { type: "session.resume", session_id: "s1", ...LOCAL }]) {
      const { ask, setLocalExec } = connect(false);
      expect(await ask(msg)).toMatchObject({ type: "error", code: "LOCAL_TOOLS_UNSUPPORTED", message: expect.stringContaining("LOCAL_TOOLS_SERVER_URL") });
      expect(setLocalExec).not.toHaveBeenCalled();
    }
  });

  it("starts where they can", async () => {
    const { ask, setLocalExec } = connect(true);
    expect(await ask({ type: "session.start", profile_id: "p1", ...LOCAL })).toMatchObject({ type: "session.ready" });
    expect(setLocalExec).toHaveBeenCalledWith(expect.any(String), { root: "/home/me/project" });
  });

  it("doesn't affect other chats", async () => {
    expect(await connect(false).ask({ type: "session.start", profile_id: "p1" })).toMatchObject({ type: "session.ready" });
  });
});
