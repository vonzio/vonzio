import { describe, expect, it } from "vitest";
import { replayReason, withoutCurrentMessage } from "./context-replay.js";

describe("replayReason", () => {
  it.each([
    ["a new chat", { model: "a" }, null],
    ["a chat the agent can resume", { lastRunModel: "a", model: "a", resumeId: "x" }, null],
    ["a chat after a server restart", { lastRunModel: "a", model: "a" }, "restarted"],
    ["a chat after a server restart, no model set", { lastRunModel: "a" }, "restarted"],
    ["another model", { lastRunModel: "a", model: "b", resumeId: "x" }, "model-switch"],
    ["a chat brought back from expired", { lastRunModel: "a", model: "a", resumeId: "x", flagged: true }, "restarted"],
  ] as const)("%s", (_name, chat, expected) => {
    expect(replayReason(chat)).toBe(expected);
  });
});

describe("withoutCurrentMessage", () => {
  it("removes the message being answered, and only that one", () => {
    expect(withoutCurrentMessage("[User]: hi\n[Assistant]: yo\n---\n[User]: hi", "hi")).toBe("[User]: hi\n[Assistant]: yo\n---");
    expect(withoutCurrentMessage("[User]: hi", "hi")).toBe("");
    expect(withoutCurrentMessage("[User]: hi\n[Assistant]: yo", "hi")).toBe("[User]: hi\n[Assistant]: yo");
  });
});
