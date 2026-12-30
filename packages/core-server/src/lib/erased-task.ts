import type { schema } from "../db/index.js";

type TaskRow = typeof schema.tasks.$inferInsert;

/** What is left of a task whose chat was deleted: its usage, and none of its text. */
export function withoutTaskText<T extends Partial<TaskRow>>(task: T): T {
  return {
    ...task,
    ...("prompt" in task && { prompt: "" }),
    ...("error" in task && { error: null }),
    ...("claude_md" in task && { claude_md: null }),
    ...("workspace" in task && { workspace: null }),
    ...("output_schema" in task && { output_schema: null }),
    ...(task.result && { result: { ...task.result, text: "", tool_calls: [], structured_output: undefined } }),
  };
}
