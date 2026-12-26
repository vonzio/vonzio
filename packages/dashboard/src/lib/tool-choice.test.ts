import { describe, expect, it } from "vitest";
import { AGENT_TOOL_GROUPS, STANDARD_AGENT_TOOLS } from "@vonzio/shared";
import { flip, MORE_SWITCHES, STANDARD_SWITCHES, toolsInUse } from "./tool-choice.js";

const PLAN = ["EnterPlanMode", "ExitPlanMode"];

describe("tool choice", () => {
  it("shows the standard set as on when nothing is saved", () => {
    expect(toolsInUse([])).toEqual(STANDARD_AGENT_TOOLS);
    expect(toolsInUse(["Read"])).toEqual(["Read"]);
  });

  it("adds to the standard set, and goes back to it", () => {
    const planning = flip([], PLAN);
    expect(planning).toEqual([...STANDARD_AGENT_TOOLS, ...PLAN]);
    expect(flip(planning, PLAN)).toEqual([]);
  });

  it("takes a standard tool away", () => {
    expect(flip([], ["Bash"])).toEqual(STANDARD_AGENT_TOOLS.filter((t) => t !== "Bash"));
  });

  it("completes a half-chosen plan mode", () => {
    expect(flip(["Read", "EnterPlanMode"], PLAN)).toEqual(["Read", ...PLAN]);
  });

  it("keeps the last built-in tool", () => {
    expect(flip(["Read"], ["Read"])).toEqual(["Read"]);
    expect(flip(["Read", "my_tool"], ["Read"])).toEqual(["Read", "my_tool"]);
  });

  it("offers every tool once, plan mode as one switch", () => {
    const all = [...STANDARD_SWITCHES, ...MORE_SWITCHES];
    expect(all.flatMap((s) => s.tools).sort()).toEqual(AGENT_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => t.name)).sort());
    expect(MORE_SWITCHES[0]).toMatchObject({ label: "Plan mode", tools: PLAN });
  });

  it("has readable words for every tool", () => {
    const all = [...STANDARD_SWITCHES, ...MORE_SWITCHES];
    expect(all.filter((s) => s.tools.includes(s.label) || !s.description)).toEqual([]);
    expect(new Set(all.map((s) => s.label)).size).toBe(all.length);
  });
});
