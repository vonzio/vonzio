import type { ContainerManager } from "@vonzio/shared";
import type { McpServerConfig } from "@vonzio/shared";
import type { TaskAttachment } from "@vonzio/shared";
import { LIVE_AGENT_PID_FILE, LiveAgents, type LiveAgentSpec, type LiveAgentsConfig } from "./live-agents.js";

export interface GoalVerdict {
  done: boolean;
  missing: string[];
  progress_made: boolean;
  rationale: string;
}

export type GoalStopReason =
  | "done"
  | "max_iterations"
  | "budget"
  | "no_progress"
  | "judge_error"
  | "agent_error"
  | "waiting_for_user";

/** Independent judge request — dispatched in place of a TaskPayload to run the
 *  completion judge inside the container (where model access lives). */
export interface JudgePayload {
  goal: string;
  acceptance_criteria?: string[];
  agent_result: string;
  prior_missing?: string[];
  /** Omitted → the SDK's default model. On gateway providers the alias-remap
   *  envs pin that default to the session's model, so "no model" is the
   *  correct spelling of "whatever this session actually runs on". */
  model?: string;
  effort?: string;
}

export interface AgentMessage {
  type: "init" | "token" | "tool_use" | "tool_result" | "result" | "error" | "exit" | "ask_user" | "verdict"
    /** Live agents only (see live-agents.ts). */
    | "turn_end" | "restart"
    /** The agent is busy with something none of the others tell about. */
    | "activity";
  session_id?: string;
  /** Set on `verdict` messages from a judge-mode dispatch. */
  verdict?: GoalVerdict;
  text?: string;
  /** On `token`: a piece of a message still being written, not a whole one. */
  partial?: boolean;
  /** On `tool_use` and `tool_result`: which call it is about. */
  id?: string;
  tool?: string;
  input?: Record<string, unknown>;
  output?: string;
  /** On `tool_result`: the call failed or was refused. */
  is_error?: boolean;
  result?: {
    text: string;
    structured_output?: unknown;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    turns: number;
  };
  error?: string;
  code?: number;
}

export interface ToolFilePayload {
  name: string;
  code: string;
}

export interface TaskPayload {
  prompt: string;
  allowed_tools?: string[];
  disallowed_tools?: string[];
  /** Built-in tools sent to the model (see agent-tools.ts). */
  tools?: string[];
  max_turns?: number;
  max_budget_usd?: number;
  session_id?: string;
  resume?: boolean;
  output_schema?: Record<string, unknown>;
  mcp_servers?: McpServerConfig[];
  tool_files?: ToolFilePayload[];
  system_prompt?: string;
  agents?: Record<string, { description: string; prompt: string; tools?: string[]; model?: string }>;
  has_skills?: boolean;
  /** Whether the effective model accepts image input. When false, the runner
   *  blocks image Reads so a non-vision model degrades instead of hard-failing. */
  supports_images?: boolean;
  model?: string;
  effort?: string;
  attachments?: TaskAttachment[];
  /** Attached pictures (container paths) the runner shows in the message. */
  images?: string[];
  /** Started before its first message: have the provider read (and cache) the
   *  fixed part of the prompt meanwhile. */
  preread?: boolean;
}

// Where the agent records its own PID inside the container (see dispatch()).
// Session abort reads this to kill the agent process group without stopping
// the container.
const AGENT_PID_FILE = "/tmp/vonzio-agent.pid";

export class AgentCommunicator {
  private activeExecs = new Map<string, AbortController>();

  readonly live: LiveAgents;

  constructor(
    private manager: ContainerManager,
    liveConfig: LiveAgentsConfig = { idleMs: 0, max: 0 },
    log: { info(obj: Record<string, unknown>, msg: string): void } = { info() {} },
  ) {
    this.live = new LiveAgents(manager, liveConfig, log);
  }

  /** Run one message of a chat on the workspace's open agent, keeping it open
   *  for the next one. Takes over `spec.release`. */
  async *dispatchLive(
    containerId: string,
    payload: TaskPayload,
    env: Record<string, string> | undefined,
    spec: LiveAgentSpec,
  ): AsyncIterable<AgentMessage> {
    const controller = new AbortController();
    const turn = this.live.runTurn(containerId, payload, env, spec, controller.signal);
    if (!turn) {
      try {
        yield* this.dispatch(containerId, payload, env);
      } finally {
        spec.release();
      }
      return;
    }
    this.activeExecs.set(containerId, controller);
    try {
      yield* turn;
    } finally {
      if (this.activeExecs.get(containerId) === controller) this.activeExecs.delete(containerId);
    }
  }

  async *dispatch(
    containerId: string,
    payload: TaskPayload,
    env?: Record<string, string>,
  ): AsyncIterable<AgentMessage> {
    const controller = new AbortController();
    this.activeExecs.set(containerId, controller);

    try {
      const stdin = JSON.stringify(payload) + "\n";
      // Record the agent's own PID to a file so abort() can kill THIS process
      // (and its tool/bash children) inside the container while keeping the
      // container — and its long-running dev servers — alive. `exec` replaces
      // the shell with node so the recorded $$ is node's PID. Without this,
      // aborting only stops us reading the stream; the agent keeps running.
      const stream = this.manager.execInContainer(
        containerId,
        ["sh", "-c", `echo $$ > ${AGENT_PID_FILE}; exec node /app/dist/index.js`],
        stdin,
        env,
      );

      let lastNonJsonLines: string[] = [];

      for await (const line of stream) {
        if (controller.signal.aborted) break;

        try {
          const msg = JSON.parse(line) as AgentMessage;
          lastNonJsonLines = []; // reset on successful parse
          yield msg;

          if (msg.type === "exit") break;
        } catch {
          // Capture non-JSON lines (stderr, crash output) for error reporting
          lastNonJsonLines.push(line);
        }
      }

      // If process ended with non-JSON output and no clean exit, emit it as an error
      if (lastNonJsonLines.length > 0) {
        yield { type: "error", error: lastNonJsonLines.join("\n") } as AgentMessage;
      }
    } finally {
      if (this.activeExecs.get(containerId) === controller) this.activeExecs.delete(containerId);
    }
  }

  /**
   * Run the independent completion judge inside the container (a single model
   * call via the same env/gateway the agent uses) and resolve with its verdict.
   * Throws if the judge errors or produces no verdict.
   */
  async judge(
    containerId: string,
    judge: JudgePayload,
    env?: Record<string, string>,
  ): Promise<GoalVerdict> {
    const stdin = JSON.stringify({ judge }) + "\n";
    const stream = this.manager.execInContainer(
      containerId,
      ["node", "/app/dist/index.js"],
      stdin,
      env,
    );
    for await (const line of stream) {
      let msg: AgentMessage | null = null;
      try {
        msg = JSON.parse(line) as AgentMessage;
      } catch {
        continue; // ignore non-JSON (stderr) lines
      }
      if (msg.type === "verdict" && msg.verdict) return msg.verdict;
      if (msg.type === "error") throw new Error(msg.error ?? "judge error");
    }
    throw new Error("judge produced no verdict");
  }

  async abort(containerId: string, keepContainer = false): Promise<void> {
    const controller = this.activeExecs.get(containerId);
    if (controller) {
      // Stops OUR read loop immediately so the UI goes quiet at once.
      controller.abort();
    }
    this.live.close(containerId);
    if (!keepContainer) {
      // Batch mode: stopping the whole container is the kill.
      try {
        await this.manager.stopContainer(containerId, 10);
      } catch {
        // Container may already be stopped
      }
      return;
    }
    // Session mode: aborting the read loop is NOT enough — the agent process is
    // still running inside the container and will keep executing tool calls.
    // Kill the recorded agent PID (and its process group, to catch tool/bash
    // children) with TERM then KILL, while leaving the container — and its
    // dev servers — running.
    await this.killAgentProcess(containerId);
  }

  /** Kill the in-container agent process (TERM, then KILL after a grace) using
   *  the PID it recorded at launch. Best-effort; never throws. */
  private async killAgentProcess(containerId: string): Promise<void> {
    // `-$P` targets the process group; `$P` the process itself — belt and
    // suspenders since the agent may or may not be a group leader. The brief
    // sleep gives a clean SIGTERM shutdown before the hard SIGKILL.
    const files = `${AGENT_PID_FILE} ${LIVE_AGENT_PID_FILE}`;
    const script =
      `PIDS=$(cat ${files} 2>/dev/null); [ -z "$PIDS" ] && exit 0; rm -f ${files}; ` +
      `for P in $PIDS; do kill -TERM -"$P" 2>/dev/null; kill -TERM "$P" 2>/dev/null; done; ` +
      `sleep 1; ` +
      `for P in $PIDS; do kill -KILL -"$P" 2>/dev/null; kill -KILL "$P" 2>/dev/null; done; true`;
    try {
      // Drain the exec stream so the kill actually runs to completion.
      for await (const _line of this.manager.execInContainer(containerId, ["sh", "-c", script])) {
        // no output expected; consume to drive the command
      }
    } catch {
      // Container gone or exec failed — nothing more we can do.
    }
  }

  isRunning(containerId: string): boolean {
    return this.activeExecs.has(containerId);
  }
}
