import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "./event-log.js";

describe("EventLog.pendingText", () => {
  it("is the text not yet written, and reading it does not split the block", () => {
    const dir = mkdtempSync(join(tmpdir(), "event-log-"));
    try {
      const log = new EventLog(dir);
      expect(log.pendingText("s")).toBe("");
      log.append("s", "token", { text: "infor" });
      expect(log.pendingText("s")).toBe("infor");
      log.append("s", "token", { text: "mation" });
      log.append("s", "tool_use", { tool: "Bash" });
      expect(log.pendingText("s")).toBe("");
      expect(log.read("s").map((e) => e.data.text ?? e.type)).toEqual(["information", "tool_use"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
