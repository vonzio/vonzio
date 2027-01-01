import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { completeText } from "../services/byok-connection.js";
import { ConnectionManager } from "./connection.js";
import { setupWsHandler, type WsHandlerOptions } from "./handler.js";

vi.mock("../services/byok-connection.js", async (original) => ({ ...await original<object>(), completeText: vi.fn() }));

describe("naming a chat", () => {
  let workspace: { session_id: string; profile_id: string; name: string | null };
  let said: string[];
  let orchestrator: EventEmitter;
  const answer = (text = "Sure.") => {
    orchestrator.emit("task:done", "t", "s", { text });
    return new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    workspace = { session_id: "s", profile_id: "p", name: "hi" };
    said = ["hi"];
    orchestrator = new EventEmitter();
    vi.mocked(completeText).mockReset().mockResolvedValue("Sheet Music Recognition");
    setupWsHandler({ get: () => {} } as never, {
      connectionManager: new ConnectionManager(),
      orchestrator,
      sessionRegistry: { get: () => workspace },
      workspaceService: { update: async (_id: string, fields: { name: string }) => { workspace.name = fields.name; } },
      profileService: { getResolved: async () => ({ resolved_provider: "openai", resolved_api_key: "k", model: "m" }) },
      eventLog: { append: () => {}, read: () => said.map((text) => ({ type: "user_message", data: { text } })) },
      imageRewriterService: { signImagesIn: async (_id: string, text: string) => text },
    } as unknown as WsHandlerOptions);
  });

  it("happens once there is a topic, and only once", async () => {
    await answer("Hello!");
    expect(workspace.name).toBe("hi");
    said.push("Read these 90 pages of sheet music");
    await answer();
    expect(workspace.name).toBe("Sheet Music Recognition");
    said.push("Now write a poem");
    await answer();
    expect(completeText).toHaveBeenCalledTimes(1);
  });

  it("does not ask again when the title is what the user said", async () => {
    workspace.name = "Fix the build";
    said = ["Fix the build"];
    vi.mocked(completeText).mockResolvedValue("Fix the build");
    await answer();
    await answer();
    expect(completeText).toHaveBeenCalledTimes(1);
  });

  it("asks once when turns end faster than the model answers", async () => {
    said = ["Fix the build"];
    vi.mocked(completeText).mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve("Build Fix"), 50)));
    workspace.name = null;
    await answer();
    await answer();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(workspace.name).toBe("Build Fix");
    expect(completeText).toHaveBeenCalledTimes(1);
  });

  it("leaves a name somebody gave it, also while it is being named", async () => {
    workspace.name = "My project";
    said = ["Fix the build"];
    await answer();
    expect(completeText).not.toHaveBeenCalled();
    workspace.name = "Fix the build";
    vi.mocked(completeText).mockImplementation(async () => { workspace.name = "Mine"; return "Build Fix"; });
    await answer();
    expect(workspace.name).toBe("Mine");
  });
});
