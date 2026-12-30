import { describe, it, expect } from "vitest";
import { anthropicToChatRequest } from "../src/translate.js";
import { rewriteMessagesBody } from "../src/passthrough.js";

// What the SDK sends once the model has loaded a tool with ToolSearch.
const request = () => ({
  model: "some-model",
  messages: [
    { role: "user", content: "Read widget 7" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "ToolSearch", input: { query: "select:mcp__x__widget_7" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "tool_reference", tool_name: "mcp__x__widget_7" }] }] },
  ],
  tools: [
    { name: "ToolSearch", description: "Loads tools", input_schema: { type: "object" } },
    { name: "DeferredToolPlaceholder", description: "never call this tool", input_schema: { type: "object" }, defer_loading: true },
    { name: "mcp__x__widget_7", description: "Reads widget 7", input_schema: { type: "object" }, defer_loading: true },
  ],
});
const SAID = "Loaded, you can call it now: mcp__x__widget_7";

describe("tools loaded on demand", () => {
  it("are said to be loaded, and offered, to a model of another provider", () => {
    const out = anthropicToChatRequest(request());
    expect(out.messages.at(-1)).toMatchObject({ role: "tool", name: "ToolSearch", content: SAID });
    expect(out.tools?.map((t) => (t as { name?: string }).name)).toEqual(["ToolSearch", "mcp__x__widget_7"]);
  });

  it("are so on Ollama Cloud too, without the fields only Anthropic knows", () => {
    const out = JSON.parse(rewriteMessagesBody(Buffer.from(JSON.stringify(request()))).toString());
    expect(out.messages.at(-1).content[0].content).toEqual([{ type: "text", text: SAID }]);
    expect(out.tools.map((t: { name: string }) => t.name)).toEqual(["ToolSearch", "mcp__x__widget_7"]);
    expect(JSON.stringify(out)).not.toMatch(/defer_loading|tool_reference/);
  });

  it("leave any other request as it was", () => {
    const raw = Buffer.from(JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }], tools: [{ name: "Read", input_schema: {} }] }));
    expect(rewriteMessagesBody(raw)).toBe(raw);
  });
});
