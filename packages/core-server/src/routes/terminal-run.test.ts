import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { RUN_ENV } from "./terminal-run.js";

describe("RUN_ENV", () => {
  const bash = (script: string) => spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH, ...RUN_ENV }, encoding: "utf8" });

  it("is a function bash takes from the environment", () => {
    const { stdout, stderr } = bash("type -t _vz_run");
    expect([stdout.trim(), stderr]).toEqual(["function", ""]);
  });
  it("says how the last command ended, at each prompt", () => {
    expect(bash('(exit 3); eval "$PROMPT_COMMAND"').stdout).toBe("\x1b]7337;run;ready;3\x07");
  });
});
