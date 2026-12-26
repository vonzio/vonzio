import { createInterface } from "node:readline";
import { runTask } from "./runner.js";
import { emit } from "./emit.js";

// The SDK would have the model name each new session, next to the first answer.
// Nothing here uses that name, and on a local model it delays the answer.
process.env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE ??= "1";

// The SDK warns that canUseTool goes unused next to bypassPermissions. We pass
// it for the question and plan tools, which it does decide (see ask-user.ts).
process.removeAllListeners("warning");
process.on("warning", (w: Error & { code?: string }) => {
  if (w.code !== "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED") console.error(`${w.name}: ${w.message}`);
});

async function main() {
  // The first line is the whole request. Only a live agent reads further ones.
  const rl = createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  const input = ((await lines.next()).value as string | undefined) ?? "";

  if (!input) {
    emit({ type: "error", error: "No input received on stdin" });
    process.exit(1);
  }

  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    emit({ type: "error", error: "Invalid JSON on stdin" });
    process.exit(1);
  }

  if (payload && typeof payload === "object" && payload.live) {
    const { runLive } = await import("./live.js");
    const code = await runLive(payload, lines);
    emit({ type: "exit", code });
    process.exit(code);
  }
  rl.close();

  try {
    // Judge mode: a payload with a `judge` field runs the completion judge
    // (a single model call) instead of an agent turn, and emits one verdict.
    if (payload && typeof payload === "object" && payload.judge) {
      const { judgeGoal } = await import("./judge.js");
      const verdict = await judgeGoal(payload.judge);
      emit({ type: "verdict", verdict });
      emit({ type: "exit", code: 0 });
      return;
    }
    await runTask(payload);
    emit({ type: "exit", code: 0 });
  } catch (err) {
    emit({
      type: "error",
      error: err instanceof Error ? err.message : String(err),
    });
    emit({ type: "exit", code: 1 });
    process.exit(1);
  }
}

main();
