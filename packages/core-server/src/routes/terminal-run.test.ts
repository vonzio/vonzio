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
  it("is not passed on to the shells started inside", () => {
    const { stdout, stderr } = bash('eval "$PROMPT_COMMAND" > /dev/null; type -t _vz_run; bash -c \'echo "[$PROMPT_COMMAND$PS0$(type -t _vz_run)]"\'');
    expect([stdout, stderr]).toEqual(["function\n[]\n", ""]);
  });
  it("goes to the folder a block run aside ended in, if it says one", () => {
    const { stdout, stderr } = bash('cd /; f=$(mktemp); echo /usr > $f; _vz_run $f 3; echo "$? $PWD"; f=$(mktemp); _vz_run $f 0; echo "$? $PWD"; ls $f 2>/dev/null');
    expect([stdout, stderr]).toEqual(["3 /usr\n0 /usr\n", ""]);
  });
});
