import { homedir } from "node:os";
import { join } from "node:path";
import { emit } from "./emit.js";

/**
 * Questions and plans. The turn ends when the agent asks something, and the
 * answer comes back as the user's next message: nothing waits in between, so
 * the answer may take a day and come from any surface.
 *
 * A plan is shown as ordinary text followed by a yes/no question, which every
 * chat surface already knows how to show.
 */

export const PLAN_TOOL = "ExitPlanMode";
const ASK_TOOL = "AskUserQuestion";

/** Calls that this file reports itself, once the SDK has accepted them. */
export const isAsking = (tool: string) => tool === ASK_TOOL || tool === PLAN_TOOL;

/** The agent's own draft of a plan. The user gets the plan itself. */
export function isPlanDraft(tool: string, input: unknown): boolean {
  const path = (input as { file_path?: unknown } | undefined)?.file_path;
  return (tool === "Write" || tool === "Edit") && typeof path === "string" && /\/plans\/[^/]+\.md$/.test(path) && path.startsWith(configDir());
}

const configDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

const PLAN_QUESTION = {
  question: "Go ahead with this plan? You can also write what to change.",
  header: "Plan",
  multiSelect: false,
  options: [
    { label: "Yes, go ahead", description: "Carry out the plan" },
    { label: "No, stop here", description: "Change nothing" },
  ],
};

/** In plan mode the SDK leaves these to us; what only reads never gets here. */
const CHANGES_THINGS = ["Bash", "Write", "Edit", "NotebookEdit"];

type HookInput = Record<string, unknown>;

/** The SDK options that let an agent ask, and keep it from acting on a plan
 *  nobody has agreed to. */
export function askingOptions() {
  let planning = false;
  return {
    preToolUse: {
      hooks: [async (input: HookInput) => {
        planning = input.permission_mode === "plan";
        const tool = input.tool_name as string;
        if (!isAsking(tool)) return {};
        const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
        const id = input.tool_use_id as string | undefined;

        if (tool === PLAN_TOOL) {
          const plan = typeof toolInput.plan === "string" ? toolInput.plan.trim() : "";
          if (!plan) return deny("There is no plan to show yet. Write it to your plan file, then call this tool again.");
          emit({ type: "token", text: `\n\n${plan}` });
          emit({ type: "tool_use", id, tool: ASK_TOOL, input: { questions: [PLAN_QUESTION], plan } });
          return endTurn(
            "The user now sees this plan and is asked whether to go ahead. Their next message is the answer. " +
            "If they agree, carry the plan out. If they want changes, enter plan mode again and show the new plan. " +
            "Until they agree, change nothing.",
          );
        }

        const questions = Array.isArray(toolInput.questions) ? toolInput.questions as Array<{ question?: string }> : [];
        emit({ type: "tool_use", id, tool: ASK_TOOL, input: toolInput });
        return endTurn(
          "The user now sees this. Their next message is the answer: an option, their own words, or \"skip\"." +
          // The dashboard goes through all of them; chat apps show the first.
          (questions.length > 1 ? ` It lists each question with its answer. If it is a bare answer instead, they only saw the first question ("${questions[0]?.question ?? ""}"): ask the others again, one per call, if you still need them.` : ""),
        );
      }],
    },
    // Without this the SDK keeps the question and plan tools from the model.
    canUseTool: async (tool: string, input: Record<string, unknown>) =>
      planning && CHANGES_THINGS.includes(tool)
        ? { behavior: "deny", message: "You are in plan mode: only look, change nothing. Show your plan with ExitPlanMode first." }
        : { behavior: "allow", updatedInput: input },
  };
}

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
}

function endTurn(note: string) {
  return { ...deny(note), continue: false, stopReason: "Waiting for the user's answer." };
}
