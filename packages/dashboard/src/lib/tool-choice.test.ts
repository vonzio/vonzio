import { describe, expect, it } from "vitest";
import { STANDARD_AGENT_TOOLS } from "@vonzio/shared";
import { flip, toolsInUse, TOOL_SWITCHES } from "./tool-choice.js";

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

  it("offers plan mode as one switch", () => {
    const labels = TOOL_SWITCHES.flatMap((g) => g.switches.map((s) => s.label));
    expect(labels).toContain("Plan mode");
    expect(labels).not.toContain("ExitPlanMode");
  });
});
