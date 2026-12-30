/**
 * Tools the SDK loads on demand. It lists their names in a note, and once the
 * model asks for one through ToolSearch, adds its definition to the request.
 * Two parts of that only mean something to Anthropic's own API: a placeholder
 * tool that is never to be called, and an answer made of `tool_reference`
 * blocks, which any other model would read as an empty one.
 */
type Block = { type?: string; content?: unknown; [k: string]: unknown };

const PLACEHOLDER = "DeferredToolPlaceholder";

/** Says the same in words. Returns true if anything changed. */
export function spellOutLoadedTools(body: {
  messages?: Array<{ content?: unknown } | null>;
  tools?: Array<Record<string, unknown>>;
} | null | undefined): boolean {
  if (!body) return false;
  let changed = false;
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content as Block[]) {
      if (block?.type !== "tool_result" || !Array.isArray(block.content)) continue;
      const parts = block.content as Block[];
      const names = parts.filter((p) => p?.type === "tool_reference").map((p) => String(p.tool_name));
      if (names.length === 0) continue;
      block.content = [
        ...parts.filter((p) => p?.type !== "tool_reference"),
        { type: "text", text: `Loaded, you can call ${names.length === 1 ? "it" : "them"} now: ${names.join(", ")}` },
      ];
      changed = true;
    }
  }
  if (Array.isArray(body.tools)) {
    const kept = body.tools.filter((t) => t?.name !== PLACEHOLDER);
    if (kept.length !== body.tools.length) changed = true;
    for (const tool of kept) {
      if (!tool || !("defer_loading" in tool)) continue;
      delete tool.defer_loading;
      changed = true;
    }
    body.tools = kept;
  }
  return changed;
}
