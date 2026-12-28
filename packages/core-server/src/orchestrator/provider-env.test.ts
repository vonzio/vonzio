import { describe, it, expect } from "vitest";
import { Orchestrator } from "./orchestrator.js";

type Profile = { id: string; resolved_provider?: string; resolved_api_key?: string; resolved_base_url?: string };

/** buildEnvFromProfile with only the dependencies it reads. */
function envFor(profile: Omit<Profile, "id">): Promise<Record<string, string>> {
  const build = (Orchestrator.prototype as unknown as {
    buildEnvFromProfile(this: unknown, p: Profile): Promise<Record<string, string>>;
  }).buildEnvFromProfile;
  return build.call({ deps: { config: {}, gitProviderService: { envFor: async () => ({}) } } }, { id: "p1", ...profile });
}

describe("SDK attribution header", () => {
  it.each([
    { resolved_provider: "openai", resolved_base_url: "https://llm.example.com/v1" },
    { resolved_provider: "ollama" },
    { resolved_provider: "opencode" },
  ])("is off for $resolved_provider, so the prompt cache survives", async (p) => {
    const env = await envFor({ ...p, resolved_api_key: "k" });
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe("0");
  });

  it.each(["api_key", "claude_subscription"])("is reset to the SDK default for %s, even on a reused container", async (provider) => {
    const env = await envFor({ resolved_provider: provider, resolved_api_key: "k" });
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe("");
  });
});
