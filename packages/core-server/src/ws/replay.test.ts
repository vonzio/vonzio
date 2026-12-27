import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { ConnectionManager } from "./connection.js";
import { setupWsHandler, type WsHandlerOptions } from "./handler.js";

// A page stays subscribed to every chat it has opened, and drops what is about
// another chat than the one on screen. It can only do that when told which.
it("says which chat every message is about", async () => {
  let onConnect!: (socket: unknown, request: unknown) => void;
  const session = { session_id: "s1", user_id: "u1", profile_id: "p1", status: "active", container_id: "c1" };
  const orchestrator = Object.assign(new EventEmitter(), { supportsLocalTools: false });
  setupWsHandler({ get: (_path: string, _opts: unknown, handler: typeof onConnect) => { onConnect = handler; } } as never, {
    connectionManager: new ConnectionManager(),
    orchestrator,
    sessionRegistry: { resurrect: async () => session, get: () => session, updateActivity: () => {} },
    profileService: { get: async () => ({ id: "p1" }) },
    eventLog: {
      append: () => {},
      pendingText: () => "half an answ",
      read: () => [
        { seq: 1, ts: 1, type: "user_message", data: { type: "user_message", session_id: "s1", text: "Question" } },
        { seq: 2, ts: 2, type: "text", data: { text: "Answer" } },
      ],
    },
    imageRewriterService: { forSession: async () => null, signImagesIn: async (_id: string, text: string) => text },
    containerManager: { getContainerName: async () => "c1" },
  } as unknown as WsHandlerOptions);
  const sent: Array<Record<string, unknown>> = [];
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: (d: string) => { sent.push(JSON.parse(d)); }, ping() {}, close() {} });
  onConnect(socket, { user: { id: "u1", role: "user" } });

  socket.emit("message", Buffer.from(JSON.stringify({ type: "session.resume", session_id: "s1" })));
  await vi.waitFor(() => expect(sent.at(-1)?.type).toBe("session.ready"));
  orchestrator.emit("task:failed", "t1", "s1", "It broke");

  expect(sent.map((m) => m.type)).toEqual(["session.replay_start", "user_message", "text", "session.replay_done", "stream.sync", "session.ready", "error"]);
  expect(sent.map((m) => m.session_id)).toEqual(sent.map(() => "s1"));
});
