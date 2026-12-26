import { describe, expect, it } from "vitest";
import { buildMcpServers } from "./tool-loader.js";

describe("buildMcpServers", () => {
  it("gives a server its own time per call, when it has one", async () => {
    const servers = await buildMcpServers([], [
      { name: "slow", type: "http", url: "http://x/slow", timeout: 450_000 },
      { name: "plain", type: "http", url: "http://x/plain" },
    ]);
    expect(servers?.slow).toMatchObject({ timeout: 450_000 });
    expect(servers?.plain).not.toHaveProperty("timeout");
  });
});
