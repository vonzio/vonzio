/**
 * The Agent SDK's built-in tools an agent can be given. Kept by hand, since the
 * SDK gives names only; agent-runner/src/agent-tools.test.ts asks the installed
 * SDK for each of them, so an SDK update that changes the set fails CI.
 */
export interface AgentTool {
  name: string;
  description: string;
}

/** In display order: most used first. */
export const AGENT_TOOL_GROUPS: readonly { label: string; tools: readonly AgentTool[] }[] = [
  {
    label: "File I/O",
    tools: [
      { name: "Read", description: "Read files from the filesystem" },
      { name: "Edit", description: "Make targeted edits to existing files" },
      { name: "Write", description: "Create or overwrite files" },
      { name: "NotebookEdit", description: "Edit Jupyter notebooks" },
      { name: "Grep", description: "Search file contents with regex" },
      { name: "Glob", description: "Find files by pattern" },
    ],
  },
  {
    label: "Shell",
    tools: [
      { name: "Bash", description: "Run shell commands" },
    ],
  },
  {
    label: "Web",
    tools: [
      { name: "WebFetch", description: "Read web pages and online PDFs" },
      { name: "WebSearch", description: "Search the web" },
    ],
  },
  {
    label: "Delegation",
    tools: [
      { name: "Agent", description: "Spawn specialized subagents" },
      { name: "Skill", description: "Invoke user-defined skills" },
      { name: "ToolSearch", description: "Load deferred tool schemas" },
    ],
  },
  {
    label: "Plan",
    tools: [
      { name: "EnterPlanMode", description: "Enter planning mode" },
      { name: "ExitPlanMode", description: "Exit planning mode" },
      { name: "AskUserQuestion", description: "Ask the user a question with options" },
    ],
  },
  {
    label: "Tasks",
    tools: [
      { name: "TaskCreate", description: "Add a step to the agent's to-do list" },
      { name: "TaskGet", description: "Read one to-do step" },
      { name: "TaskList", description: "List the to-do steps" },
      { name: "TaskUpdate", description: "Update a to-do step" },
      { name: "TaskStop", description: "Stop a background command or subagent" },
    ],
  },
  {
    label: "Worktree",
    tools: [
      { name: "EnterWorktree", description: "Create an isolated git worktree" },
      { name: "ExitWorktree", description: "Exit and clean up worktree" },
    ],
  },
  {
    label: "Cron",
    tools: [
      { name: "CronCreate", description: "Create a scheduled task" },
      { name: "CronDelete", description: "Delete a scheduled task" },
      { name: "CronList", description: "List scheduled tasks" },
    ],
  },
  {
    label: "MCP",
    tools: [
      { name: "ListMcpResourcesTool", description: "List the resources of connected MCP servers" },
      { name: "ReadMcpResourceTool", description: "Read a resource of a connected MCP server" },
    ],
  },
  {
    label: "System",
    tools: [
      { name: "Monitor", description: "Monitor file or process changes" },
    ],
  },
];

/**
 * What an agent gets when nothing is selected.
 *
 * Every definition sent is prompt the model reads before its first word, on
 * each new conversation. On a slow or self-hosted model that is most of the
 * wait, so an agent starts with a small set and the rest is opt-in.
 */
export const STANDARD_AGENT_TOOLS: readonly string[] = [
  "Read", "Write", "Edit", "Bash", "Glob", "Grep",
  "WebFetch", "WebSearch", "Skill", "AskUserQuestion",
];
