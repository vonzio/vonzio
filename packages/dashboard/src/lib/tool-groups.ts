/**
 * Pairs a chat's tool calls with their results and folds runs of them into
 * groups, so a turn reads as one line of work and an answer rather than a
 * stack of cards.
 */
import { siteOf } from "./web-search.js";

/** The parts of a chat message this needs. */
export interface ToolMessage {
  id: string;
  role: string;
  content: string;
  tool?: string;
  toolInput?: Record<string, unknown>;
  toolId?: string;
  toolFailed?: boolean;
  timestamp: Date;
}

export interface ToolCall {
  /** Id of its first message: stable while the call is running. */
  key: string;
  tool: string;
  input?: Record<string, unknown>;
  /** Undefined until the result is in. */
  output?: string;
  failed: boolean;
  start: Date;
  end?: Date;
}

export type ChatItem<M> =
  | { kind: "message"; message: M; index: number }
  | { kind: "tools"; key: string; calls: ToolCall[]; index: number };

const isTool = (m: ToolMessage) => m.role === "tool_use" || m.role === "tool_result";
const sameInput = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/**
 * Messages in order, with each run of tool calls as one item. `standsAlone`
 * calls (a file, an image, a table: things to look at) get an item of their
 * own; `hidden` ones are left out.
 */
export function groupToolCalls<M extends ToolMessage>(
  messages: M[],
  { hidden, standsAlone }: { hidden: (tool: string) => boolean; standsAlone: (call: ToolCall) => boolean },
): ChatItem<M>[] {
  const items: ChatItem<M>[] = [];
  const byId = new Map<string, ToolCall>();
  let run: { calls: ToolCall[]; index: number } | null = null;

  const close = () => {
    let calls: ToolCall[] = [];
    const index = run?.index ?? 0;
    const flush = () => {
      if (calls.length) items.push({ kind: "tools", key: calls[0].key, calls, index });
      calls = [];
    };
    for (const call of run?.calls ?? []) {
      if (standsAlone(call)) {
        flush();
        calls.push(call);
        flush();
      } else {
        calls.push(call);
      }
    }
    flush();
    run = null;
  };

  messages.forEach((m, index) => {
    if (!isTool(m)) {
      close();
      items.push({ kind: "message", message: m, index });
      return;
    }
    const tool = m.tool ?? "";
    if (hidden(tool)) return;
    // Older chats have no ids. There a call is announced again right before
    // its result, so the result belongs to the latest one still waiting.
    const waiting: ToolCall[] = (run?.calls ?? []).filter((c) => c.tool === tool && c.output === undefined);
    let call = m.toolId
      ? byId.get(m.toolId)
      : m.role === "tool_result"
        ? lastAnnounced(waiting)
        : waiting.find((c) => sameInput(c.input, m.toolInput));
    if (!call) {
      call = { key: m.id, tool, input: m.toolInput, failed: false, start: m.timestamp };
      run ??= { calls: [], index };
      run.calls.push(call);
      if (m.toolId) byId.set(m.toolId, call);
    }
    if (m.role === "tool_use") {
      if (m.toolInput) call.input = m.toolInput;
      announced.set(call, index);
    } else {
      call.output = m.content;
      call.failed = m.toolFailed === true;
      call.end = m.timestamp;
    }
  });
  close();
  return items;
}

const announced = new WeakMap<ToolCall, number>();
function lastAnnounced(calls: ToolCall[]): ToolCall | undefined {
  return calls.reduce<ToolCall | undefined>((a, b) => (a && (announced.get(a) ?? -1) > (announced.get(b) ?? -1) ? a : b), undefined);
}

const pathOf = (input?: Record<string, unknown>) => (input?.file_path ?? input?.notebook_path) as string | undefined;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a kind of call did, for n of them. */
const DID: Record<string, (n: number) => string> = {
  page: (n) => `read ${plural(n, "page")}`,
  web: () => "searched the web",
  read: (n) => `read ${plural(n, "file")}`,
  search: () => "searched files",
  edit: (n) => `edited ${plural(n, "file")}`,
  write: (n) => `wrote ${plural(n, "file")}`,
  command: (n) => `ran ${plural(n, "command")}`,
  agent: (n) => `ran ${plural(n, "subagent")}`,
  plan: () => "started planning",
  other: (n) => `used ${plural(n, "other tool")}`,
};
const KIND: Record<string, keyof typeof DID> = {
  WebFetch: "page", WebSearch: "web", Read: "read", Grep: "search", Glob: "search",
  Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Write: "write", Bash: "command", Task: "agent", Agent: "agent", EnterPlanMode: "plan",
};

/** "Read 3 pages, searched files": one line for finished calls. */
export function describeCalls(calls: ToolCall[]): string {
  const kinds = new Map<string, Set<string>>();
  for (const c of calls) {
    const kind = KIND[c.tool] ?? "other";
    const seen = kinds.get(kind) ?? new Set();
    // The same file read or edited twice is one file.
    const file = ["read", "edit", "write"].includes(kind) ? pathOf(c.input) : undefined;
    seen.add(file ?? c.key);
    kinds.set(kind, seen);
  }
  const text = [...kinds].map(([kind, seen]) => (kinds.size === 1 && kind === "other" ? `used ${plural(seen.size, "tool")}` : DID[kind](seen.size))).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What the calls still waiting for a result are doing. */
export function describeRunning(calls: ToolCall[]): string {
  const open = calls.filter((c) => c.output === undefined);
  const call = open.at(-1);
  if (!call) return describeCalls(calls);
  const input = call.input ?? {};
  const text = (v: unknown) => (typeof v === "string" ? v.split("\n")[0] : "");
  const file = pathOf(input)?.split("/").pop() ?? "a file";
  const now = ({
    page: () => `Reading ${siteOf(text(input.url)) || "a page"}`,
    web: () => `Searching the web${text(input.query) ? ` for ${text(input.query)}` : ""}`,
    read: () => `Reading ${file}`,
    search: () => "Searching files",
    edit: () => `Editing ${file}`,
    write: () => `Writing ${file}`,
    command: () => `Running ${text(input.command) || "a command"}`,
    agent: () => "Running a subagent",
    plan: () => "Starting to plan",
    other: () => `Using ${call.tool.split("__").pop()}`,
  } as Record<string, () => string>)[KIND[call.tool] ?? "other"]();
  return open.length > 1 ? `${now} and ${open.length - 1} more` : now;
}

/** Time from the first call to the last result, or null when it isn't known or worth showing. */
export function elapsed(calls: ToolCall[]): string | null {
  const end = Math.max(...calls.map((c) => c.end?.getTime() ?? 0));
  const seconds = Math.round((end - Math.min(...calls.map((c) => c.start.getTime()))) / 1000);
  if (!(seconds >= 1)) return null;
  return duration(seconds);
}

export function duration(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The calls at the end of the chat, if one of them still waits for its result. */
export function runningCalls(messages: ToolMessage[], hidden: (tool: string) => boolean): ToolCall[] | null {
  const last = groupToolCalls(messages, { hidden, standsAlone: () => false }).at(-1);
  return last?.kind === "tools" && last.calls.some((c) => c.output === undefined) ? last.calls : null;
}
