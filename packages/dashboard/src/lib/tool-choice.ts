import { AGENT_TOOL_GROUPS, STANDARD_AGENT_TOOLS } from "@vonzio/shared";

/** One switch on the tools screen; it can stand for tools that only work together. */
export interface ToolSwitch {
  label: string;
  description: string;
  tools: string[];
}

/** What people read instead of the SDK's names. */
const WORDS: Record<string, [label: string, description: string]> = {
  Read: ["Read files", "Open files, pictures and PDFs in the workspace"],
  Write: ["Write files", "Create a file or replace it"],
  Edit: ["Edit files", "Change part of a file"],
  Bash: ["Run commands", "Use the shell: install, build, test, start servers"],
  Glob: ["Find files", "Look for files by name"],
  Grep: ["Search in files", "Look for text inside files"],
  WebFetch: ["Read web pages", "Open a link or an online PDF"],
  WebSearch: ["Search the web", "Look things up online"],
  Skill: ["Use skills", "Follow the skills you gave this agent"],
  AskUserQuestion: ["Ask you questions", "Offer choices when it needs a decision"],
  EnterPlanMode: ["Plan mode", "Show a plan and wait for your yes before changing anything"],
  Agent: ["Use subagents", "Hand part of the work to another agent"],
  NotebookEdit: ["Edit notebooks", "Change cells in Jupyter notebooks"],
  ToolSearch: ["Load tools on demand", "Fetch a tool's details only when it is needed"],
  TaskCreate: ["Add to-do steps", "Keep a to-do list for longer work"],
  TaskGet: ["Read a to-do step", "See the details of one step"],
  TaskList: ["List to-do steps", "See what is done and what is left"],
  TaskUpdate: ["Update to-do steps", "Mark a step started or done"],
  TaskStop: ["Stop background work", "End a command or subagent that is still running"],
  EnterWorktree: ["Open a git worktree", "Work on a separate copy of the repository"],
  ExitWorktree: ["Close a git worktree", "Leave the separate copy and clean it up"],
  CronCreate: ["Schedule prompts", "Run a prompt later or at set times in this chat"],
  CronDelete: ["Cancel scheduled prompts", "Remove one that was scheduled"],
  CronList: ["List scheduled prompts", "See what is scheduled"],
  ListMcpResourcesTool: ["List MCP resources", "See what connected MCP servers offer to read"],
  ReadMcpResourceTool: ["Read MCP resources", "Open one of those resources"],
  Monitor: ["Watch background work", "Follow a running command and react to its output"],
};

/** Tools that are no use without each other share the first one's switch. */
const TOGETHER: Record<string, string[]> = { EnterPlanMode: ["EnterPlanMode", "ExitPlanMode"] };
const FOLLOWS = new Set(Object.values(TOGETHER).flatMap((tools) => tools.slice(1)));

const ALL_TOOLS = AGENT_TOOL_GROUPS.flatMap((g) => g.tools);
const switchFor = (name: string): ToolSwitch => {
  const [label, description] = WORDS[name] ?? [name, ALL_TOOLS.find((t) => t.name === name)?.description ?? ""];
  return { label, description, tools: TOGETHER[name] ?? [name] };
};

export const STANDARD_SWITCHES = STANDARD_AGENT_TOOLS.map(switchFor);
/** Plan mode first: it is the one people look for. */
export const MORE_SWITCHES = ALL_TOOLS.map((t) => t.name)
  .filter((name) => !STANDARD_AGENT_TOOLS.includes(name) && !FOLLOWS.has(name))
  .sort((a, b) => Number(b === "EnterPlanMode") - Number(a === "EnterPlanMode"))
  .map(switchFor);

const BUILT_IN = new Set(ALL_TOOLS.map((t) => t.name));
export const isCustomTool = (name: string) => !BUILT_IN.has(name);

export const everyTool = () => [...BUILT_IN];
/** What stays on when all are turned off. Naming none would mean the standard
 *  set, and reading is the one that changes nothing. */
export const FEWEST = "Read";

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
