// An agent calls notify_user over HTTP: each chat channel must be told which
// session sends, or an answer to the notification can't continue that chat.
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { NotificationService, type NotificationServiceDeps } from "../services/notification-service.js";
import { notifyMcpPlugin, type NotifyMcpOptions } from "./notify-mcp.js";

async function notifyThrough(type: string, args: Record<string, unknown>) {
  const sent: Array<{ kind: string; metadata?: Record<string, unknown> }> = [];
  const integration = { id: `int_${type}`, type, config: {} };
  const notificationService = new NotificationService({
    integrationService: { getByUserAndType: async () => integration, getDefault: async () => integration },
    notificationBus: { dispatch: async (req: (typeof sent)[number]) => { sent.push(req); return { ok: true }; } },
    db: { insert: () => ({ values: async () => {} }) },
  } as unknown as NotificationServiceDeps);
  const app = Fastify();
  await app.register(notifyMcpPlugin, {
    notificationService,
    resolveSession: () => ({ userId: "u1", sessionId: "chat-1" }),
  } as unknown as NotifyMcpOptions);
  const res = await app.inject({
    method: "POST", url: "/mcp/notify", headers: { authorization: "Bearer t" },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "notify_user", arguments: { message: "Ready", ...args } } },
  });
  await app.close();
  expect(res.json().result.isError).toBeFalsy();
  return sent;
}

describe("notify_user", () => {
  it.each([
    ["slack", { channel: "slack" }],
    ["slack", {}],
    ["telegram", { channel: "telegram" }],
    ["telegram", { channel: "telegram:int_telegram" }],
  ])("tells %s which chat sends (%o)", async (type, args) => {
    const sent = await notifyThrough(type, args);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: type, metadata: { userId: "u1", sessionId: "chat-1" } });
  });
});
