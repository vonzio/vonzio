import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "./event-log.js";

describe("EventLog.delete", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "event-log-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("erases what was said, for good, and keeps the id taken", () => {
    const log = new EventLog(dir);
    log.append("s", "user_message", { text: "a secret" });
    log.append("s", "token", { text: "half an ans" });
    log.delete("s");
    // The turn that was running reports late.
    log.append("s", "token", { text: "wer" });
    log.append("s", "turn.done", { result_text: "a secret" });
    log.flushTokens("s");

    expect(readFileSync(join(dir, "s.jsonl"), "utf-8")).toBe("");
    expect(log.read("s")).toEqual([]);
    expect(log.exists("s")).toBe(true);
    expect(new EventLog(dir).exists("s")).toBe(true);
  });

  it("leaves other sessions alone, and refuses a path", () => {
    const log = new EventLog(dir);
    log.append("other", "user_message", { text: "kept" });
    log.delete("s");
    expect(log.read("other")).toHaveLength(1);
    expect(() => log.delete("../other")).toThrow("Invalid session id");
  });
});
