import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLive } from "./live.js";
import type { TaskPayload } from "./types.js";

// The real SDK with a scripted model: what matters here is what the SDK does
// with a question, which a mock would only repeat back to us.

type Block = Record<string, unknown>;
type Reply = (request: string) => Block[];
const call = (id: string, name: string, input: Block): Block => ({ type: "tool_use", id, name, input });
const text = (t: string): Block => ({ type: "text", text: t });

describe("questions and plans", () => {
  let server: Server;
  let requests: string[];
  let replies: Reply[];
  let out: string;
  let dir: string;
  let send: (prompt: string | null) => void;
  let lines: AsyncIterator<string>;
  const events = () => out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Block);
  const asked = () => events().filter((e) => e.tool === "AskUserQuestion");
  const turns = (n: number) => vi.waitFor(() => expect(events().filter((e) => e.type === "turn_end")).toHaveLength(n), { timeout: 30_000 });

  beforeEach(async () => {
    requests = [];
    out = "";
    dir = mkdtempSync(join(tmpdir(), "ask-user-"));
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; }).on("end", () => {
        const parsed = body.startsWith("{") ? JSON.parse(body) as { tools?: unknown[] } : {};
        let blocks = [text("ok")];
        if (parsed.tools?.length) {
          requests.push(body);
          blocks = replies.shift()?.(body) ?? [text("nothing left")];
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        const event = (type: string, data: Block) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        event("message_start", { message: { id: `m${Math.random()}`, type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        blocks.forEach((b, index) => {
          event("content_block_start", { index, content_block: b.type === "text" ? { type: "text", text: "" } : { ...b, input: {} } });
          event("content_block_delta", { index, delta: b.type === "text" ? { type: "text_delta", text: b.text } : { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
          event("content_block_stop", { index });
        });
        event("message_delta", { delta: { stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
        event("message_stop", {});
        res.end();
      });
    });
    await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
    vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv("ANTHROPIC_API_KEY", "none");
    vi.stubEnv("HOME", dir);
    vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write);

    const queue: Array<string | null> = [];
    let wake: (() => void) | null = null;
    send = (prompt) => { queue.push(prompt); wake?.(); };
    lines = {
      async next() {
        while (!queue.length) await new Promise<void>((r) => { wake = r; });
        const prompt = queue.shift()!;
        return prompt === null ? { value: undefined, done: true } : { value: JSON.stringify({ prompt }), done: false };
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    server.closeAllConnections();
    server.close();
  });

  const start = () => runLive({
    prompt: "hi", live: true, model: "claude-sonnet-5",
    tools: ["Read", "Write", "Bash", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode"],
  } as TaskPayload, lines);
  const question = (q: string) => ({ question: q, header: "Colour", multiSelect: false, options: [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }] });

  it("ends the turn on a question and takes the next message as the answer", async () => {
    replies = [
      () => [text("One thing first."), call("q1", "AskUserQuestion", { questions: [question("Which colour?"), question("And the frame?")] })],
      () => [text("Blue it is.")],
    ];
    const done = start();
    await turns(1);
    // No second call to the model: the agent waits.
    expect(requests).toHaveLength(1);
    expect(asked()).toEqual([expect.objectContaining({ id: "q1", input: { questions: [question("Which colour?"), question("And the frame?")] } })]);
    // Being refused is how the SDK sees it; it is no failed step to the user.
    expect(events().filter((e) => e.type === "tool_result" || e.type === "error")).toEqual([]);

    send("Blue");
    await turns(2);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("they only saw the first question");
    expect(requests[1]).toContain("Blue");
    expect(out).toContain("Blue it is.");
    send(null);
    expect(await done).toBe(0);
  }, 60_000);

  it("changes nothing until the user agrees to the plan", async () => {
    const early = join(dir, "early.txt");
    const agreed = join(dir, "agreed.txt");
    replies = [
      () => [call("p0", "EnterPlanMode", {})],
      () => [call("w1", "Write", { file_path: early, content: "x" })],
      () => [call("b1", "Bash", { command: `echo x > ${early}`, description: "x" })],
      (request) => [call("w2", "Write", { file_path: /\/[^"\\\s]*\/plans\/[^"\\\s]+\.md/.exec(request)![0], content: "# Plan\n1. Write the file" })],
      () => [call("p1", "ExitPlanMode", {})],
      () => [call("b2", "Bash", { command: `echo x > ${agreed}`, description: "x" })],
      () => [text("Done.")],
    ];
    const done = start();
    await turns(1);
    expect(requests).toHaveLength(5);
    expect(existsSync(early)).toBe(false);
    const list = events();
    // The plan is shown once, not also as the file it was drafted in.
    expect(out.split("1. Write the file")).toHaveLength(3); // the text, and the copy that goes with the question
    const shown = list.findIndex((e) => e.type === "token" && String(e.text).includes("1. Write the file"));
    const ask = list.findIndex((e) => e.tool === "AskUserQuestion");
    expect(shown).toBeGreaterThan(-1);
    expect(ask).toBeGreaterThan(shown);

    send("Yes, go ahead");
    await turns(2);
    expect(existsSync(agreed)).toBe(true);
    send(null);
    expect(await done).toBe(0);
  }, 60_000);
});
