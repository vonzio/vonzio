import { describe, it, expect, vi, afterEach } from "vitest";
import { webSearchAvailable } from "./web-search.js";

afterEach(() => vi.unstubAllGlobals());

const GATEWAY = { LLM_GATEWAY_MODE: "openai", ANTHROPIC_BASE_URL: "http://127.0.0.1:11434", ANTHROPIC_API_KEY: "k" };

describe("webSearchAvailable", () => {
  it("trusts Anthropic to run its own search", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await webSearchAvailable({})).toBe(true);
    expect(await webSearchAvailable({ ...GATEWAY, LLM_GATEWAY_MODE: "passthrough" })).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("asks the gateway for other providers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ available: true })));
    expect(await webSearchAvailable(GATEWAY)).toBe(true);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ available: false })));
    expect(await webSearchAvailable(GATEWAY)).toBe(false);
  });

  it("waits for a gateway that is still starting, then gives up", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      if (++calls < 3) throw new Error("ECONNREFUSED");
      return Response.json({ available: true });
    }));
    expect(await webSearchAvailable(GATEWAY)).toBe(true);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    expect(await webSearchAvailable(GATEWAY, 250)).toBe(false);
  });
});
