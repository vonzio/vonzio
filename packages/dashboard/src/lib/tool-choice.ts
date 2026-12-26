import { AGENT_TOOL_GROUPS, STANDARD_AGENT_TOOLS } from "@vonzio/shared";

/** One switch on the tools screen; it can stand for tools that only work together. */
export interface ToolSwitch {
  label: string;
  description: string;
  tools: string[];
}

const PLAN_MODE: ToolSwitch = {
  label: "Plan mode",
  description: "Show a plan and wait for a yes before changing anything",
  tools: ["EnterPlanMode", "ExitPlanMode"],
};

export const TOOL_SWITCHES: Array<{ label: string; switches: ToolSwitch[] }> = AGENT_TOOL_GROUPS.map((g) => ({
  label: g.label,
  switches: g.tools.flatMap((t) =>
    t.name === PLAN_MODE.tools[0] ? [PLAN_MODE]
      : PLAN_MODE.tools.includes(t.name) ? []
        : [{ label: t.name, description: t.description, tools: [t.name] }]),
}));

const BUILT_IN = new Set(AGENT_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => t.name)));
export const isCustomTool = (name: string) => !BUILT_IN.has(name);

/** The tools an agent really has: naming none means the standard set. */
export function toolsInUse(saved: string[]): string[] {
  return saved.every((t) => t.startsWith("mcp__")) ? [...STANDARD_AGENT_TOOLS, ...saved] : saved;
}

/** What to save. The standard set is saved as "none named", so the agent
 *  follows it when it changes. */
export function toSave(tools: string[]): string[] {
  const standard = tools.length === STANDARD_AGENT_TOOLS.length && STANDARD_AGENT_TOOLS.every((t) => tools.includes(t));
  return standard ? [] : tools;
}

/** Turn a switch on or off. The last built-in tool stays: none at all would
 *  mean the standard set again. */
export function flip(saved: string[], tools: string[]): string[] {
  const now = toolsInUse(saved);
  const on = tools.every((t) => now.includes(t));
  const rest = now.filter((t) => !tools.includes(t));
  if (on && !rest.some((t) => !isCustomTool(t))) return saved;
  return toSave(on ? rest : [...rest, ...tools]);
}
