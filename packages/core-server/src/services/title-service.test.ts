import { beforeEach, describe, it, expect, vi } from "vitest";
import { clean, heuristicTitle, isGreeting, isUnnamed, titleChat, userMessages, type TitleAgent } from "./title-service.js";
import { completeText } from "./byok-connection.js";

vi.mock("./byok-connection.js", () => ({ completeText: vi.fn() }));
const ask = vi.mocked(completeText);

describe("titleChat()", () => {
  const agent = { resolved_provider: "openai", resolved_api_key: "k", resolved_api_key_id: "key", api_key_id: "key", model: "big", small_model: "small" } as TitleAgent;
  const models = () => ask.mock.calls.map((c) => c[1]);
  beforeEach(() => { ask.mockReset(); ask.mockResolvedValue("Sheet Music Recognition"); });

  it("waits for a topic, then names the chat after it", async () => {
    expect(await titleChat(["hi"], "Hello! How can I help?", agent, "big")).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    expect(await titleChat(["hi", "Read these 90 pages of sheet music"], "Sure.", agent, "big")).toBe("Sheet Music Recognition");
    expect(JSON.stringify(ask.mock.calls[0][2])).toContain("90 pages of sheet music");
    ask.mockResolvedValue("None.");
    expect(await titleChat(["so, here we are"], "Indeed.", agent, "big")).toBeNull();
  });

  it("asks the small model first, and the main one if that fails", async () => {
    await titleChat(["Fix the build"], "", agent, "big");
    expect(models()).toEqual(["small"]);
    ask.mockReset().mockRejectedValueOnce(new Error("404")).mockResolvedValueOnce("Build Fix");
    expect(await titleChat(["Fix the build"], "", agent, "big")).toBe("Build Fix");
    expect(models()).toEqual(["small", "big"]);
  });

  it("leaves the small model out when the chat runs on another key", async () => {
    await titleChat(["Fix the build"], "", { ...agent, resolved_api_key_id: "other" }, "theirs");
    expect(models()).toEqual(["theirs"]);
  });

  it("uses the words of the first real message when no model answers", async () => {
    ask.mockRejectedValue(new Error("down"));
    expect(await titleChat(["hello", "please fix the build"], "", agent, "big", { orWords: true })).toBe("Fix the build");
    expect(await titleChat(["please fix the build"], "", null, null, { orWords: true })).toBe("Fix the build");
    expect(await titleChat(["please fix the build"], "", agent, "big")).toBeNull();
  });
});

describe("isGreeting()", () => {
  it("tells a greeting from a request", () => {
    for (const m of ["hi", "Hello!", "hey there 👋", "Hi, how are you?", "ça va ?", "test", "👋", "hi 👋🏼", "hello ❤️", "hey 👨‍💻", "Good morning Claude"]) expect(isGreeting(m), m).toBe(true);
    for (const m of ["hi\n[q3.pdf]", "hi, fix the build", "test the login page", "hello world in Rust", "What is 2+2?"]) expect(isGreeting(m), m).toBe(false);
  });
});

describe("isUnnamed()", () => {
  it("only counts a name the chat started with", () => {
    const first = "Explain in great detail\nthe entire history of Rome ";
    for (const name of [null, "", "New session...", "Explain in great detail\nthe entire...", first]) {
      expect(isUnnamed(name, first), String(name)).toBe(true);
      expect(isUnnamed(name, `[The user is replying to your message: "Done."]\n\n${first}`), `quoted ${name}`).toBe(true);
      expect(isUnnamed(name, `${first.trim()}\n[score.pdf]`), `with a file ${name}`).toBe(true);
    }
    for (const name of ["My project", "Investigating...", "Rome", "Explain", "..."]) expect(isUnnamed(name, first), name).toBe(false);
    expect(isUnnamed("Deployment", "Help with my app\n\nDeployment")).toBe(false);
  });
});

describe("userMessages()", () => {
  it("includes the names of the files", () => {
    const said = (data: Record<string, unknown>) => ({ type: "user_message", data });
    expect(userMessages([said({ text: "", files: [{ name: "score.pdf" }] }), { type: "text", data: { text: "ok" } }, said({ text: " " }), said({ text: "hi", files: [{ name: "q3.pdf" }] })])).toEqual(["[score.pdf]", "hi\n[q3.pdf]"]);
  });
});

describe("title-service clean()", () => {
  it("returns null for empty/whitespace", () => {
    expect(clean("")).toBeNull();
    expect(clean(null)).toBeNull();
    expect(clean(undefined)).toBeNull();
    expect(clean("   \n  ")).toBeNull();
  });

  it("strips surrounding quotes and trailing punctuation", () => {
    expect(clean('"Why the sky is blue"')).toBe("Why the sky is blue");
    expect(clean("Sky colors.")).toBe("Sky colors");
    expect(clean("Sudoku game?")).toBe("Sudoku game");
  });

  it("drops a leading Title: label", () => {
    expect(clean("Title: Build a Sudoku game")).toBe("Build a Sudoku game");
    expect(clean("title - Togo head of state")).toBe("Togo head of state");
  });

  it("takes the last non-empty line (reasoning models emit the answer last)", () => {
    expect(clean("Let me think about this...\n\nTogo's President")).toBe("Togo's President");
  });

  it("rejects an over-long reply (likely a paragraph, not a title)", () => {
    const long = "x".repeat(120);
    expect(clean(long)).toBeNull();
  });

  it("keeps a normal short title unchanged", () => {
    expect(clean("Why Sky Is Blue And Rainbows")).toBe("Why Sky Is Blue And Rainbows");
  });
});

describe("title-service heuristicTitle()", () => {
  it("strips a leading filler phrase and capitalizes", () => {
    expect(heuristicTitle("can you build a sudoku game")).toBe("Build a sudoku game");
    expect(heuristicTitle("please summarize this")).toBe("Summarize this");
  });

  it("truncates long prompts at a word boundary", () => {
    const t = heuristicTitle("Explain in great detail the entire history of the Roman empire please");
    expect(t.length).toBeLessThanOrEqual(40);
    expect(t).not.toMatch(/\s$/);
  });

  it("falls back to Untitled for empty input", () => {
    expect(heuristicTitle("")).toBe("Untitled");
  });
});
