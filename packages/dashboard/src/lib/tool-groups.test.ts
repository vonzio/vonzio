import { describe, it, expect } from "vitest";
import { groupToolCalls, describeCalls, describeRunning, elapsed, isToolRunning, type ToolMessage, type ToolCall } from "./tool-groups.js";

let n = 0;
const at = (s: number) => new Date(1_700_000_000_000 + s * 1000);
const use = (tool: string, input: Record<string, unknown>, toolId?: string, s = 0): ToolMessage => ({ id: `m${++n}`, role: "tool_use", content: "", tool, toolInput: input, toolId, timestamp: at(s) });
const res = (tool: string, content: string, toolId?: string, s = 0, toolFailed = false): ToolMessage => ({ id: `m${++n}`, role: "tool_result", content, tool, toolId, toolFailed, timestamp: at(s) });
const say = (role: string, content: string): ToolMessage => ({ id: `m${++n}`, role, content, timestamp: at(0) });
const opts = { hidden: (t: string) => t === "TodoWrite", standsAlone: (c: ToolCall) => c.tool === "Write" };
const shape = (messages: ToolMessage[]) => groupToolCalls(messages, opts).map((i) => (i.kind === "message" ? i.message.role : i.calls.map((c) => `${c.tool}:${c.input?.url ?? c.input?.pattern ?? ""}=${c.failed ? "!" : ""}${c.output ?? "…"}`)));

describe("groupToolCalls", () => {
  it("folds a run of calls and pairs each with its own result, whatever the order", () => {
    expect(shape([
      say("user", "go"),
      use("WebFetch", { url: "a" }, "1"), use("WebFetch", { url: "b" }, "2"), use("Grep", { pattern: "x" }, "3"),
      res("WebFetch", "B", "2"), res("Grep", "no match", "3", 0, true), res("WebFetch", "A", "1"),
      say("assistant", "done"),
    ])).toEqual(["user", ["WebFetch:a=A", "WebFetch:b=B", "Grep:x=!no match"], "assistant"]);
  });

  it("starts a new group after text, and lets files stand alone", () => {
    expect(shape([
      use("Bash", {}, "1"), res("Bash", "ok", "1"),
      say("assistant", "now the file"),
      use("Bash", {}, "2"), use("Write", {}, "3"), use("Bash", {}, "4"), use("Bash", {}, "5"),
      res("Bash", "ok", "2"), res("Write", "ok", "3"), res("Bash", "ok", "4"), res("Bash", "ok", "5"),
    ])).toEqual([["Bash:=ok"], "assistant", ["Bash:=ok"], ["Write:=ok"], ["Bash:=ok", "Bash:=ok"]]);
  });

  it("leaves hidden tools out without splitting the group", () => {
    expect(shape([use("Bash", {}, "1"), use("TodoWrite", {}, "2"), use("Bash", {}, "3")])).toEqual([["Bash:=…", "Bash:=…"]]);
  });

  it("pairs older chats, which announce a call again before its result", () => {
    // As the chat keeps them: consecutive calls of one tool were merged into the last.
    expect(shape([
      use("WebFetch", { url: "b" }), res("WebFetch", "B"),
      use("WebFetch", { url: "a" }), res("WebFetch", "A"),
      use("Read", { url: "r" }), use("Grep", { pattern: "g" }), use("Read", { url: "r" }), res("Read", "R"), use("Grep", { pattern: "g" }), res("Grep", "G"),
    ])).toEqual([["WebFetch:b=B", "WebFetch:a=A", "Read:r=R", "Grep:g=G"]]);
  });

  it("keeps a group's key while its calls come in", () => {
    const messages = [use("Bash", {}, "1"), use("Bash", {}, "2")];
    const key = (m: ToolMessage[]) => (groupToolCalls(m, opts)[0] as { key: string }).key;
    expect(key([...messages, res("Bash", "ok", "2")])).toBe(key(messages.slice(0, 1)));
  });
});

const calls = (messages: ToolMessage[]) => (groupToolCalls(messages, opts)[0] as { calls: ToolCall[] }).calls;

describe("the line a group shows", () => {
  it("counts what was done, a file once", () => {
    expect(describeCalls(calls([
      use("WebFetch", {}, "1"), use("WebFetch", {}, "2"), use("Read", { file_path: "/a" }, "3"), use("Read", { file_path: "/a" }, "4"), use("Grep", {}, "5"), use("Grep", {}, "6"), use("Bash", {}, "7"), use("mcp__x__y", {}, "8"),
    ]))).toBe("Read 2 pages, read 1 file, searched files, ran 1 command, used 1 other tool");
    expect(describeCalls(calls([use("mcp__x__y", {}, "1"), use("mcp__x__z", {}, "2")]))).toBe("Used 2 tools");
  });

  it("says what is still running", () => {
    const messages = [use("WebFetch", { url: "https://www.apple.com/shop" }, "1"), use("Bash", { command: "npm test\nls" }, "2")];
    expect(describeRunning(calls(messages))).toBe("Running npm test and 1 more");
    expect(describeRunning(calls([...messages, res("Bash", "", "2")]))).toBe("Reading apple.com");
    expect(isToolRunning(messages, opts.hidden)).toBe(true);
    expect(isToolRunning([...messages, res("Bash", "", "2"), res("WebFetch", "", "1")], opts.hidden)).toBe(false);
    expect(isToolRunning([...messages, say("assistant", "hi")], opts.hidden)).toBe(false);
  });

  it("gives the time from the first call to the last result", () => {
    expect(elapsed(calls([use("Bash", {}, "1", 0), use("Bash", {}, "2", 1), res("Bash", "", "2", 9), res("Bash", "", "1", 4)]))).toBe("9s");
    expect(elapsed(calls([use("Bash", {}, "1", 0), res("Bash", "", "1", 125)]))).toBe("2m 5s");
    expect(elapsed(calls([use("Bash", {}, "1", 0)]))).toBeNull();
  });
});
