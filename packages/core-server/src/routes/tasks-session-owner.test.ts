import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import { taskRoutes } from "./tasks.js";
import { ajvOptions, registerSchemas } from "../openapi/index.js";
import { TaskService } from "../services/task-service.js";

/** POST /v1/tasks as user "me", on a database holding one session. */
async function submitTo(owner: string | null) {
  const rows = owner === null ? [] : [{ user_id: owner }];
  const db = { select: () => ({ from: () => ({ where: async () => rows }) }) };
  const taskService = new TaskService(db as never, {} as never, {} as never);
  const submit = vi.spyOn(taskService, "submit").mockResolvedValue({ task_id: "task_1", status: "queued", created_at: "" } as never);
  const app = Fastify({ ajv: ajvOptions });
  registerSchemas(app);
  app.addHook("onRequest", async (request) => {
    (request as { user?: unknown }).user = { id: "me", role: "user" };
  });
  app.register(taskRoutes, { taskService, profileService: { list: async () => [{ id: "p1" }] } } as never);
  const res = await app.inject({
    method: "POST", url: "/v1/tasks",
    payload: { prompt: "hi", mode: "session", profile_id: "p1", session_id: "sess_1" },
  });
  await app.close();
  return { status: res.statusCode, submitted: submit.mock.calls.length };
}

describe("POST /v1/tasks with a session_id", () => {
  it("refuses another user's session", async () => {
    expect(await submitTo("someone-else")).toEqual({ status: 404, submitted: 0 });
  });

  it("accepts the user's own session, and a new one", async () => {
    expect(await submitTo("me")).toEqual({ status: 201, submitted: 1 });
    expect(await submitTo(null)).toEqual({ status: 201, submitted: 1 });
  });
});
