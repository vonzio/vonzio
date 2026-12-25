import { describe, it, expect } from "vitest";
import { agentLabel } from "./agent-name.js";

describe("agentLabel", () => {
  it("keeps an agent's own name", () => expect(agentLabel(" Research ")).toBe("Research"));
  it("calls the first-use agent vonzio", () => {
    expect(agentLabel("default")).toBe("vonzio");
    expect(agentLabel("Default")).toBe("vonzio");
  });
  it("falls back to vonzio without a name", () => {
    expect(agentLabel(undefined)).toBe("vonzio");
    expect(agentLabel("  ")).toBe("vonzio");
  });
  it("leaves names that only contain the word", () => expect(agentLabel("Default coder")).toBe("Default coder"));
});
