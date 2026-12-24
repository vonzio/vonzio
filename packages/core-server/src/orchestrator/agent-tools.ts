/**
 * Which tools an agent's model is given.
 *
 * Every definition sent is prompt the model reads before its first word, on
 * each new conversation. On a slow or self-hosted model that is most of the
 * wait, so an agent starts with a small standard set and the rest is opt-in.
 */
export const STANDARD_AGENT_TOOLS: readonly string[] = [
  "Read", "Write", "Edit", "Bash", "Glob", "Grep",
  "WebFetch", "WebSearch", "Skill", "AskUserQuestion",
];

/**
 * The built-in tools to send for an agent's (or task's) tool list. An empty
 * list, or one naming only MCP tools, means the standard set. MCP tools come
 * from their own servers, so they are never part of this list.
 */
export function builtinToolsFor(selected: readonly string[] | null | undefined, customToolNames: readonly string[] = []): string[] {
  const custom = new Set(customToolNames);
  const builtins = (selected ?? []).filter((t) => t && !t.startsWith("mcp__") && !custom.has(t));
  return builtins.length > 0 ? [...new Set(builtins)] : [...STANDARD_AGENT_TOOLS];
}
