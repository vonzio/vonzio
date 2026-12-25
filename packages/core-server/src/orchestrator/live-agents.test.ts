import { describe, expect, it, vi } from "vitest";
import type { ContainerManager, ContainerProcess } from "@vonzio/shared";
import { AgentCommunicator, type AgentMessage, type TaskPayload } from "./agent-comms.js";
import { agentFingerprint } from "./live-agents.js";
import { demuxLines } from "../container/docker-manager.js";

/** A process the test plays the agent for. */
class FakeProcess implements ContainerProcess {
  written: Array<Record<string, unknown>> = [];
  closed = false;
  private out: string[] = [];
  private wake: (() => void) | null = null;
  onWrite: (msg: Record<string, unknown>, self: FakeProcess) => void = () => {};
  writeLine(line: string) {
    const msg = JSON.parse(line) as Record<string, unknown>;
    this.written.push(msg);
    this.onWrite(msg, this);
  }
  say(...msgs: Array<Record<string, unknown> | string>) {
    this.out.push(...msgs.map((m) => (typeof m === "string" ? m : JSON.stringify(m))));
    this.wake?.();
  }
  close() { this.closed = true; this.wake?.(); }
  lines = this.read();
  private async *read(): AsyncIterable<string> {
    for (;;) {
      while (this.out.length) yield this.out.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => { this.wake = r; });
    }
  }
}

const reply = (text: string) => [{ type: "init", session_id: "sdk-1" }, { type: "result", result: { text } }, { type: "turn_end" }];

function setup(config = { idleMs: 60_000, max: 5 }) {
  const processes: FakeProcess[] = [];
  const oneShots: string[][] = [];
  const answer = { with: (m: Record<string, unknown>, p: FakeProcess) => { if (m.prompt) p.say(...reply(`re: ${String(m.prompt)}`)); } };
  const manager = {
    startProcess: vi.fn(async () => {
      const p = new FakeProcess();
      p.onWrite = (m, self) => answer.with(m, self);
      processes.push(p);
      return p;
    }),
    async *execInContainer(_id: string, cmd: string[]) {
      oneShots.push(cmd);
      yield JSON.stringify({ type: "result", result: { text: "one-shot" } });
      yield JSON.stringify({ type: "exit", code: 0 });
    },
  } as unknown as ContainerManager;
  const comms = new AgentCommunicator(manager, config);
  const release = vi.fn();
  const run = async (payload: Partial<TaskPayload>, opts: { env?: Record<string, string>; release?: () => void } = {}) => {
    const full = { prompt: "hi", model: "m", ...payload } as TaskPayload;
    const got: AgentMessage[] = [];
    for await (const m of comms.dispatchLive("c1", full, opts.env, {
      fingerprint: agentFingerprint(full, opts.env, []), release: opts.release ?? release,
    })) got.push(m);
    return got;
  };
  return { comms, processes, oneShots, answer, run, release, manager };
}
const next = { resume: true, session_id: "sdk-1" };

describe("live agents", () => {
  it("answers follow-ups on the same process, which keeps its own credentials", async () => {
    const t = setup();
    const first = vi.fn(); const second = vi.fn();
    await t.run({ prompt: "one" }, { release: first });
    const got = await t.run({ prompt: "two", ...next }, { release: second });
    expect(t.processes).toHaveLength(1);
    expect(t.processes[0].written.map((m) => m.prompt)).toEqual(["one", "two"]);
    expect(got.map((m) => m.type)).toEqual(["init", "result"]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    t.comms.live.closeAll();
    expect(first).toHaveBeenCalled();
  });

  it.each([
    ["another model", { model: "other", ...next }, {}],
    ["new credentials", { ...next }, { env: { KEY: "2" } }],
    ["a new conversation", {}, {}],
    ["another conversation", { resume: true, session_id: "sdk-9" }, {}],
  ])("starts a new process for %s", async (_name, payload, opts) => {
    const t = setup();
    await t.run({ prompt: "one" });
    await t.run({ prompt: "two", ...payload }, opts);
    expect(t.processes).toHaveLength(2);
    expect(t.processes[0].closed).toBe(true);
    expect(t.processes[1].written[0]).toMatchObject({ prompt: "two", live: true, ...payload });
  });

  it("stays open over a change the agent made itself", async () => {
    const t = setup();
    const send = async (prompt: string, memory: string, more = {}) => {
      const payload = { prompt, ...more } as TaskPayload;
      for await (const _ of t.comms.dispatchLive("c1", payload, undefined, { fingerprint: agentFingerprint(payload, undefined, [], { memory }), release: vi.fn() })) { /* drain */ }
    };
    await send("one", "");
    t.comms.live.accept("c1", "memory", "saved it");
    await send("two", "saved it", next);
    expect(t.processes).toHaveLength(1);
    await send("three", "changed elsewhere", next);
    expect(t.processes).toHaveLength(2);
  });

  it("hands over the pictures of a follow-up without starting a new process", async () => {
    const t = setup();
    await t.run({ prompt: "one" });
    await t.run({ prompt: "two", images: ["/workspace/uploads/1/a.png"], ...next });
    expect(t.processes).toHaveLength(1);
    expect(t.processes[0].written[1]).toEqual({ prompt: "two", images: ["/workspace/uploads/1/a.png"] });
  });

  it("runs the message elsewhere when the process refuses it or died idle", async () => {
    const t = setup();
    await t.run({ prompt: "one" });
    t.answer.with = (m, p) => p === t.processes[0] ? p.say({ type: "restart" }, { type: "exit" }) : p.say(...reply("fresh"));
    expect((await t.run({ prompt: "two", ...next })).at(-1)!.result!.text).toBe("fresh");
    t.processes[1].say("Killed"); t.processes[1].close();
    await vi.waitFor(() => expect(t.comms.live.size).toBe(0));
    expect((await t.run({ prompt: "three", ...next })).at(-1)!.result!.text).toBe("fresh");
    expect(t.processes).toHaveLength(3);
  });

  it("closes after an error, and the next message starts over", async () => {
    const t = setup();
    t.answer.with = (_m, p) => p.say({ type: "init", session_id: "sdk-1" }, { type: "error", error: "boom" }, { type: "exit", code: 1 });
    expect((await t.run({})).map((m) => m.type)).toEqual(["init", "error", "exit"]);
    expect(t.comms.live.size).toBe(0);
    expect(t.release).toHaveBeenCalled();
  });

  it("reports a crash in the middle of an answer", async () => {
    const t = setup();
    t.answer.with = (_m, p) => { p.say({ type: "init", session_id: "s" }, "FATAL: out of memory"); p.close(); };
    expect((await t.run({})).at(-1)).toEqual({ type: "error", error: "FATAL: out of memory" });
  });

  it("Stop ends the turn at once and quietly, and kills the process", async () => {
    const t = setup();
    t.answer.with = (_m, p) => p.say({ type: "init", session_id: "sdk-1" }, "some stderr noise");
    const turn = t.run({ prompt: "long" });
    await vi.waitFor(() => expect(t.processes[0]?.written).toHaveLength(1));
    await t.comms.abort("c1", true);
    expect((await turn).map((m) => m.type)).toEqual(["init"]);
    expect(t.oneShots.some((c) => c.join(" ").includes("vonzio-live-agent.pid") && c.join(" ").includes("kill -TERM"))).toBe(true);
    t.answer.with = (_m, p) => p.say(...reply("back"));
    expect((await t.run({ prompt: "again", ...next })).at(-1)!.result!.text).toBe("back");
    expect(t.processes[1].written[0]).toMatchObject({ resume: true, session_id: "sdk-1" });
  });

  it("Stop while the process is starting leaves nothing behind", async () => {
    const t = setup();
    let started!: () => void;
    const start = vi.mocked(t.manager.startProcess!);
    const make = start.getMockImplementation()!;
    start.mockImplementation(async () => { await new Promise<void>((r) => { started = r; }); return make("c1", []); });
    const turn = t.run({});
    await vi.waitFor(() => expect(started).toBeDefined());
    await t.comms.abort("c1", true);
    started();
    expect(await turn).toEqual([]);
    expect(t.comms.live.size).toBe(0);
    expect(t.processes[0].closed).toBe(true);
  });

  it("answers a second message sent meanwhile in its own process", async () => {
    const t = setup();
    t.answer.with = () => {};
    const first = t.run({ prompt: "slow" });
    await vi.waitFor(() => expect(t.processes[0]?.written).toHaveLength(1));
    expect((await t.run({ prompt: "quick" })).map((m) => m.result?.text)).toContain("one-shot");
    t.processes[0].say(...reply("done"));
    expect((await first).at(-1)!.result!.text).toBe("done");
    // It never saw the other exchange, so it must not take the next message.
    expect(t.processes[0].closed).toBe(true);
  });

  it("gives the first message to an agent started ahead of it", async () => {
    const t = setup();
    const ahead = { prompt: "", model: "m" } as TaskPayload;
    await t.comms.live.startAhead("c1", { ...ahead, preread: true }, undefined, { fingerprint: agentFingerprint(ahead, undefined, []), release: t.release });
    expect(t.processes[0].written[0]).toMatchObject({ prompt: "", live: true, preread: true });
    await t.run({ prompt: "first" });
    expect(t.processes).toHaveLength(1);
    expect(t.processes[0].written[1]).toEqual({ prompt: "first" });
  });

  it("closes idle agents, and the longest-idle one to make room", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ idleMs: 1000, max: 5 });
      await t.run({});
      await vi.advanceTimersByTimeAsync(2500);
      expect(t.processes[0].closed).toBe(true);
    } finally { vi.useRealTimers(); }
    const t = setup({ idleMs: 60_000, max: 1 });
    await t.run({});
    for await (const _ of t.comms.dispatchLive("c2", { prompt: "x" }, undefined, { fingerprint: {}, release: vi.fn() })) { /* drain */ }
    expect(t.processes.map((p) => p.closed)).toEqual([true, false]);
  });
});

describe("agentFingerprint", () => {
  const payload = { prompt: "a", mcp_servers: [{ name: "mem", type: "http", headers: { Authorization: "Bearer mem_1" } }] } as unknown as TaskPayload;
  it("ignores the message and the tokens made for it, not a server's own headers", () => {
    const other = { ...payload, prompt: "b", resume: true, session_id: "s", mcp_servers: [{ name: "mem", type: "http", headers: { Authorization: "Bearer mem_2" } }] } as unknown as TaskPayload;
    expect(agentFingerprint(payload, { A: "1", B: "2" }, ["mem_1"])).toEqual(agentFingerprint(other, { B: "2", A: "1" }, ["mem_2"]));
    expect(agentFingerprint(payload, {}, [])).not.toEqual(agentFingerprint(other, {}, []));
  });
});

describe("demuxLines", () => {
  it("puts lines and characters back together across frames and chunks", async () => {
    const frame = (source: number, b: Buffer) => { const h = Buffer.alloc(8); h[0] = source; h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); };
    const text = Buffer.from('{"t":"é"}\nnext\n');
    const all = Buffer.concat([frame(1, text.subarray(0, 7)), frame(2, Buffer.from("warn\n")), frame(1, text.subarray(7)), frame(1, Buffer.from("tail"))]);
    async function* chunks() { for (let i = 0; i < all.length; i += 3) yield all.subarray(i, i + 3); }
    const got: string[] = [];
    for await (const l of demuxLines(chunks())) got.push(l);
    expect(got).toEqual(["warn", '{"t":"é"}', "next", "tail"]);
  });
});
