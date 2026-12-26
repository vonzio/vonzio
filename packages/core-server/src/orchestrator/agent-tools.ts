import { STANDARD_AGENT_TOOLS } from "@vonzio/shared";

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
