import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_TOOL_GROUPS } from "../../packages/shared/src/agent-tools.js";
import { buildOptions } from "./runner.js";

// Asks the real, installed SDK which tools it gives. No model is called: the
// SDK lists its tools before the first request, and the address leads nowhere.

/** SDK tools we leave out on purpose: they serve Claude Code's own apps. When
 *  the last test names a new tool, add it here or to AGENT_TOOL_GROUPS. */
const LEFT_OUT = [
  "DesignSync", "ListAgents", "PushNotification", "ReadMcpResourceDirTool", "ReportFindings", "ScheduleWakeup", "SendMessage", "Workflow",
];

/** Listed, but not given to our agents today: this SDK holds them back unless
 *  the caller can answer them, and the runner does not say it can. */
const NOT_GIVEN_YET = ["EnterPlanMode", "ExitPlanMode", "AskUserQuestion"];

const OURS = AGENT_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => t.name));

const home = mkdtempSync(join(tmpdir(), "agent-tools-"));
// A server with a resource: the MCP resource tools exist only next to one.
const mcpServer = join(home, "mcp.mjs");
writeFileSync(mcpServer, `
import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = {
    initialize: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "x", version: "1" } },
    "tools/list": { tools: [] },
    "resources/list": { resources: [{ uri: "x://a", name: "a" }] },
  }[m.method] ?? {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
});
`);

async function toolsGiven(tools: Options["tools"]): Promise<string[]> {
  const abortController = new AbortController();
  const run = query({
    prompt: "hi",
    options: {
      // Started as our agents are: some tools depend on it.
      ...(await buildOptions({ prompt: "hi" })),
      tools,
      disallowedTools: [],
      abortController,
      cwd: home,
      settingSources: [],
      mcpServers: { x: { command: process.execPath, args: [mcpServer], alwaysLoad: true } },
      env: {
        PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "none",
        ENABLE_TOOL_SEARCH: "true",
      },
    },
  });
  for await (const message of run) {
    if (message.type !== "system" || message.subtype !== "init") continue;
    abortController.abort();
    // The SDK still reports Agent under its first name.
    return message.tools.map((t) => (t === "Task" ? "Agent" : t));
  }
  throw new Error("the SDK never listed its tools");
}

describe("the tools an agent can be given", () => {
  it("are all tools the SDK gives", async () => {
    const given = await toolsGiven(OURS);
    expect(OURS.filter((t) => !given.includes(t))).toEqual(NOT_GIVEN_YET);
  }, 45_000);

  it("leave out no tool the SDK has, except on purpose", async () => {
    const given = await toolsGiven({ type: "preset", preset: "claude_code" });
    expect(given.length).toBeGreaterThan(10);
    expect(given.filter((t) => !OURS.includes(t) && !LEFT_OUT.includes(t))).toEqual([]);
  }, 45_000);
});
