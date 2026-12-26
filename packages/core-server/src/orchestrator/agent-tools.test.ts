import { describe, it, expect } from "vitest";
import { STANDARD_AGENT_TOOLS } from "@vonzio/shared";
import { builtinToolsFor } from "./agent-tools.js";
import { isToolEnabled } from "../mcp/platform-mcp.js";

describe("builtinToolsFor", () => {
  it("gives the standard set when nothing is selected", () => {
    expect(builtinToolsFor(undefined)).toEqual(STANDARD_AGENT_TOOLS);
    expect(builtinToolsFor([])).toEqual(STANDARD_AGENT_TOOLS);
  });

  it("sends exactly the selected built-ins", () => {
    expect(builtinToolsFor(["Read", "CronCreate", "Read"])).toEqual(["Read", "CronCreate"]);
  });

  it("does not let MCP or custom tool names stand in for a built-in selection", () => {
    expect(builtinToolsFor(["mcp__crm__find", "my_tool"], ["my_tool"])).toEqual(STANDARD_AGENT_TOOLS);
    expect(builtinToolsFor(["mcp__crm__find", "Read"])).toEqual(["Read"]);
  });

  it("leaves out questions and plans when nobody can answer", () => {
    expect(builtinToolsFor([], [], true)).toContain("AskUserQuestion");
    expect(builtinToolsFor(["Read", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode"], [], false)).toEqual(["Read"]);
  });
});

describe("isToolEnabled", () => {
  it("hides ungrouped platform tools until the agent opts in", () => {
    expect(isToolEnabled({}, [])).toBe(false);
    expect(isToolEnabled({}, ["preview_access"])).toBe(false);
    expect(isToolEnabled({}, ["platform_tools"])).toBe(true);
  });

  it("keeps grouped tools behind their own capability", () => {
    expect(isToolEnabled({ group: "profiles_write" }, ["platform_tools"])).toBe(false);
    expect(isToolEnabled({ group: "profiles_write" }, ["profiles_write"])).toBe(true);
  });

  it("gives a narrow capability the lookups it needs", () => {
    expect(isToolEnabled({ alsoFor: ["profiles_write"] }, ["profiles_write"])).toBe(true);
  });
});
