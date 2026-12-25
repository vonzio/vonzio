import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import { taskRoutes } from "./tasks.js";
import { ajvOptions, registerSchemas } from "../openapi/index.js";
import { TaskService } from "../services/task-service.js";

interface Setup {
  /** Owner in the database; absent when there is no such session. */
  owner?: string;
  /** Owner of a session that is only in memory, prepared ahead of its first message. */
  prepared?: string;
  hasLog?: boolean;
  sharedAgent?: boolean;
  sessionId?: string;
}

/** POST /v1/tasks as user "me". */
async function submit({ owner, prepared, hasLog = false, sharedAgent = false, sessionId = "sess_1" }: Setup) {
  const rows = owner ? [{ user_id: owner }] : [];
  const db = { select: () => ({ from: () => ({ where: async () => rows }) }) };
  const taskService = new TaskService(db as never, {} as never, {} as never);
  const submitted = vi.spyOn(taskService, "submit")
    .mockResolvedValue({ task_id: "task_1", status: "queued", created_at: "" } as never);
  const register = vi.fn(async () => ({}));
  const app = Fastify({ ajv: ajvOptions });
  registerSchemas(app);
  app.addHook("onRequest", async (request) => {
    (request as { user?: unknown }).user = { id: "me", role: "user" };
  });
  app.register(taskRoutes, {
    taskService,
    profileService: {
      list: async () => [{ id: "p1" }],
      get: async () => ({ id: "p1", user_id: sharedAgent ? null : "me", persistent_sessions: false }),
    },
    sessionRegistry: { get: () => (prepared ? { user_id: prepared } : null), resurrect: async () => null, register },
    eventLog: { exists: () => hasLog },
  } as never);
  const res = await app.inject({
    method: "POST", url: "/v1/tasks",
    payload: { prompt: "hi", mode: "session", profile_id: "p1", session_id: sessionId },
  });
  await app.close();
  expect(submitted).toHaveBeenCalledTimes(res.statusCode === 201 ? 1 : 0);
  return { status: res.statusCode, registeredFor: (register.mock.calls[0] as unknown[] | undefined)?.[2] };
}

describe("POST /v1/tasks with a session_id", () => {
  it("accepts the user's own session, and a new one", async () => {
    expect((await submit({ owner: "me", hasLog: true })).status).toBe(201);
    expect((await submit({})).status).toBe(201);
  });

  it("refuses another user's session, also one that is only prepared", async () => {
    expect((await submit({ owner: "someone-else" })).status).toBe(404);
    expect((await submit({ prepared: "someone-else" })).status).toBe(404);
  });

  it("refuses the id of a deleted session, whose log is still there", async () => {
    expect((await submit({ hasLog: true })).status).toBe(404);
  });

  it("refuses an id that is a path", async () => {
    for (const sessionId of ["./sess_1", "../x", "a/b", "", "."]) {
      const { status } = await submit({ sessionId });
      expect([sessionId, status]).toEqual([sessionId, 400]);
    }
  });

  it("gives a new session on a shared agent to the user who asked", async () => {
    expect(await submit({ sharedAgent: true })).toEqual({ status: 201, registeredFor: "me" });
  });
});
