import { createHash } from "node:crypto";
import type { ContainerManager, ContainerProcess } from "@vonzio/shared";
import type { AgentMessage, TaskPayload } from "./agent-comms.js";

/** Where a live agent records its PID, so Stop can kill it. */
export const LIVE_AGENT_PID_FILE = "/tmp/vonzio-live-agent.pid";

export interface LiveAgentsConfig {
  /** Close an agent that got no message for this long. 0 turns the feature off:
   *  every message then runs in a new process. */
  idleMs: number;
  /** Open agents on this server; past it the longest-idle one makes room. */
  max: number;
}

/** What a turn needs from the agent process, and what was made for it. */
export interface LiveAgentSpec {
  /** Everything fixed when the process starts, one hash per part. A process is
   *  only reused while all of it is unchanged. */
  fingerprint: Record<string, string>;
  /** Drop the credentials made for this agent. Safe to call twice. */
  release: () => void;
}

interface Logger {
  info(obj: Record<string, unknown>, msg: string): void;
}

/** One agent process kept open in a workspace between messages. */
class LiveAgent {
  /** A message is being answered. */
  busy = false;
  closed = false;
  /** Missed an exchange that ran elsewhere: close it after this message. */
  stale = false;
  /** Conversation the process holds; none until its first message. */
  sdkSessionId: string | undefined;
  lastUsed = Date.now();
  private inbox: AgentMessage[] = [];
  private noise: string[] = [];
  private wake: (() => void) | null = null;

  constructor(
    readonly containerId: string,
    readonly spec: LiveAgentSpec,
    private process: ContainerProcess,
    private onClosed: (agent: LiveAgent) => void,
  ) {
    void this.read();
  }

  private async read(): Promise<void> {
    try {
      for await (const line of this.process.lines) {
        let msg: AgentMessage;
        try {
          msg = JSON.parse(line) as AgentMessage;
        } catch {
          // stderr or a crash dump: only worth showing if nothing follows it.
          this.noise.push(line);
          if (this.noise.length > 50) this.noise.shift();
          continue;
        }
        this.noise = [];
        if (msg.type === "init" && msg.session_id) this.sdkSessionId = msg.session_id;
        this.inbox.push(msg);
        this.wake?.();
        if (msg.type === "exit") break;
      }
    } finally {
      this.shut();
    }
  }

  /** The conversation this turn continues is the one the process holds. */
  holds(payload: TaskPayload): boolean {
    return payload.resume ? this.sdkSessionId === payload.session_id : this.sdkSessionId === undefined;
  }

  /** Relay one turn. With a prompt it is sent first; without, the process was
   *  started with it. Ends at the end of the turn or of the process. */
  async *turn(prompt?: string, images?: string[]): AsyncIterable<AgentMessage> {
    this.busy = true;
    let ended = false;
    let answered = false;
    try {
      if (prompt !== undefined) {
        this.inbox = [];
        this.process.writeLine(JSON.stringify({ prompt, images }));
      }
      for (;;) {
        const msg = this.inbox.shift();
        if (msg) {
          if (msg.type === "turn_end") { ended = true; return; }
          answered = true;
          yield msg;
          if (msg.type === "exit") return;
        } else if (this.closed) {
          // Died while idle: the caller runs the message elsewhere.
          const diedIdle = prompt !== undefined && !answered;
          if (this.noise.length && !diedIdle) yield { type: "error", error: this.noise.join("\n") };
          return;
        } else {
          await new Promise<void>((resolve) => { this.wake = resolve; });
          this.wake = null;
        }
      }
    } finally {
      this.busy = false;
      this.lastUsed = Date.now();
      // Left mid-turn (Stop, an error, the turn limit): what the process does
      // from here belongs to no message, so it must not get another one.
      if (!ended || this.stale) this.close();
    }
  }

  /** Close it on purpose: whatever it was still printing is not a failure. */
  close(): void {
    this.noise = [];
    this.shut();
  }

  private shut(): void {
    if (this.closed) return;
    this.closed = true;
    this.process.close();
    this.spec.release();
    this.onClosed(this);
    this.wake?.();
  }
}

/** The open agent processes, at most one per workspace container. */
export class LiveAgents {
  private agents = new Map<string, LiveAgent>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(
    private manager: ContainerManager,
    private config: LiveAgentsConfig,
    private log: Logger,
  ) {}

  get enabled(): boolean {
    return this.config.idleMs > 0 && this.config.max > 0 && !!this.manager.startProcess;
  }

  get size(): number {
    return this.agents.size;
  }

  /** Run one turn on the workspace's open agent, or on a new one that stays
   *  open. Null: another message is being answered there, use a separate
   *  process (the open agent then closes, as it misses that exchange). */
  runTurn(
    containerId: string,
    payload: TaskPayload,
    env: Record<string, string> | undefined,
    spec: LiveAgentSpec,
    stopped: AbortSignal,
  ): AsyncIterable<AgentMessage> | null {
    const current = this.agents.get(containerId);
    if (current?.busy) {
      // Drop it from the pool now; it closes when its own turn is over.
      this.agents.delete(containerId);
      current.stale = true;
      return null;
    }
    return this.relay(containerId, payload, env, spec, stopped, current);
  }

  private async *relay(
    containerId: string,
    payload: TaskPayload,
    env: Record<string, string> | undefined,
    spec: LiveAgentSpec,
    stopped: AbortSignal,
    current: LiveAgent | undefined,
  ): AsyncIterable<AgentMessage> {
    try {
      if (current && !current.closed) {
        const changed = differences(current.spec.fingerprint, spec.fingerprint);
        if (changed.length === 0 && current.holds(payload)) {
          let started = false;
          for await (const msg of current.turn(payload.prompt, payload.images)) {
            // Refused (project settings changed) or gone before it began: the
            // message was not run, so a new process can take it.
            if (!started && (msg.type === "restart" || msg.type === "exit")) break;
            if (!started) {
              started = true;
              spec.release(); // the open agent has its own credentials
            }
            yield msg;
          }
          if (started || stopped.aborted) return;
          this.log.info({ containerId }, "live agent left before the message; starting a new one");
        } else {
          this.log.info({ containerId, changed, sameConversation: current.holds(payload) }, "live agent no longer fits; starting a new one");
        }
        current.close();
      }
      const agent = await this.open(containerId, payload, env, spec);
      if (stopped.aborted) return agent.close();
      yield* agent.turn();
    } finally {
      // Unless an open agent took them over, nothing uses them any more.
      if (this.agents.get(containerId)?.spec !== spec) spec.release();
    }
  }

  /** Start an agent before its first message (`payload.prompt` is ignored). */
  async startAhead(
    containerId: string,
    payload: TaskPayload,
    env: Record<string, string> | undefined,
    spec: LiveAgentSpec,
  ): Promise<void> {
    if (this.agents.has(containerId)) return spec.release();
    try {
      await this.open(containerId, { ...payload, prompt: "" }, env, spec);
    } catch (err) {
      spec.release();
      throw err;
    }
  }

  private async open(
    containerId: string,
    payload: TaskPayload,
    env: Record<string, string> | undefined,
    spec: LiveAgentSpec,
  ): Promise<LiveAgent> {
    this.makeRoom();
    // Without a message only a runner that knows live mode may start: an older
    // agent image would run an empty prompt. With one it simply answers it and
    // exits, like before.
    const guard = payload.prompt ? "" : "[ -f /app/dist/live.js ] || exit 0; ";
    const process = await this.manager.startProcess!(
      containerId,
      ["sh", "-c", `${guard}echo $$ > ${LIVE_AGENT_PID_FILE}; exec node /app/dist/index.js`],
      env,
    );
    const agent = new LiveAgent(containerId, spec, process, (a) => {
      if (this.agents.get(containerId) === a) this.agents.delete(containerId);
    });
    this.agents.set(containerId, agent);
    process.writeLine(JSON.stringify({ ...payload, live: true }));
    this.sweeper ??= this.startSweeper();
    return agent;
  }

  private makeRoom(): void {
    if (this.agents.size < this.config.max) return;
    const idle = [...this.agents.values()].filter((a) => !a.busy).sort((a, b) => a.lastUsed - b.lastUsed);
    idle[0]?.close();
  }

  private startSweeper(): ReturnType<typeof setInterval> {
    const timer = setInterval(() => {
      const cutoff = Date.now() - this.config.idleMs;
      for (const agent of [...this.agents.values()]) {
        if (!agent.busy && agent.lastUsed < cutoff) {
          this.log.info({ containerId: agent.containerId }, "closing idle live agent");
          agent.close();
        }
      }
    }, Math.min(30_000, this.config.idleMs));
    timer.unref();
    return timer;
  }

  /** The open agent already knows this part's new value. */
  accept(containerId: string, part: string, value: unknown): void {
    const agent = this.agents.get(containerId);
    if (agent) agent.spec.fingerprint[part] = hash(JSON.stringify(value));
  }

  isOpen(containerId: string): boolean {
    return this.agents.has(containerId);
  }

  /** Close the workspace's open agent, if any. */
  close(containerId: string): void {
    this.agents.get(containerId)?.close();
  }

  closeAll(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    for (const agent of [...this.agents.values()]) agent.close();
  }
}

/** Hash each part that is fixed when the agent starts. `secrets` are the
 *  credentials made for this turn: always new, and equal in what they allow. */
export function agentFingerprint(
  payload: TaskPayload,
  env: Record<string, string> | undefined,
  secrets: string[],
  extra: Record<string, unknown> = {},
): Record<string, string> {
  const { prompt: _p, session_id: _s, resume: _r, attachments: _a, images: _i, preread: _w, ...fixed } = payload;
  const sortedEnv = Object.entries(env ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  const parts: Record<string, unknown> = { ...fixed, ...extra, env: sortedEnv };
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(parts)) {
    if (value === undefined) continue;
    let json = JSON.stringify(value);
    for (const secret of secrets) json = json.replaceAll(secret, "");
    result[name] = hash(json);
  }
  return result;
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function differences(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
}
