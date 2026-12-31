import { beforeEach, describe, it, expect, vi } from "vitest";
import { clean, heuristicTitle, isGreeting, isUnnamed, titleChat, userMessages, type TitleAgent } from "./title-service.js";
import { completeText } from "./byok-connection.js";

vi.mock("./byok-connection.js", () => ({ completeText: vi.fn() }));
const ask = vi.mocked(completeText);

const say = (texts: string[]) => texts.map((text) => ({ text, files: [] as string[] }));

describe("titleChat()", () => {
  const agent = { resolved_provider: "openai", resolved_api_key: "k", resolved_api_key_id: "key", api_key_id: "key", model: "big", small_model: "small" } as TitleAgent;
  const models = () => ask.mock.calls.map((c) => c[1]);
  beforeEach(() => { ask.mockReset(); ask.mockResolvedValue("Sheet Music Recognition"); });

  it("waits for a topic, then names the chat after it", async () => {
    expect(await titleChat(say(["hi"]), "Hello! How can I help?", agent, "big")).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    expect(await titleChat(say(["hi", "Read these 90 pages of sheet music"]), "Sure.", agent, "big")).toBe("Sheet Music Recognition");
    expect(JSON.stringify(ask.mock.calls[0][2])).toContain("90 pages of sheet music");
    ask.mockResolvedValue("None.");
    expect(await titleChat(say(["so, here we are"]), "Indeed.", agent, "big")).toBeNull();
  });

  it("shows the model the topic of a long chat, and names it after a file too", async () => {
    await titleChat(say(["hi", "Migrate the schema", ...Array(9).fill("yes"), "Now the seeds"]), "", agent, "big");
    expect(JSON.stringify(ask.mock.calls[0][2])).toMatch(/Migrate the schema.*Now the seeds/);
    await titleChat([{ text: "hi", files: ["q3-report.pdf"] }], "", agent, "big");
    expect(JSON.stringify(ask.mock.calls[1][2])).toContain("q3-report.pdf");
    ask.mockRejectedValue(new Error("down"));
    expect(await titleChat([{ text: "hi", files: ["score.pdf"] }], "", agent, "big", { orWords: true })).toBe("Score.pdf");
  });

  it("asks the small model first, and the main one if that fails", async () => {
    await titleChat(say(["Fix the build"]), "", agent, "big");
    expect(models()).toEqual(["small"]);
    ask.mockReset().mockRejectedValueOnce(new Error("404")).mockResolvedValueOnce("Build Fix");
    expect(await titleChat(say(["Fix the build"]), "", agent, "big")).toBe("Build Fix");
    expect(models()).toEqual(["small", "big"]);
  });

  it("leaves the small model out when the chat runs on another key", async () => {
    await titleChat(say(["Fix the build"]), "", { ...agent, resolved_api_key_id: "other" }, "theirs");
    expect(models()).toEqual(["theirs"]);
  });

  it("uses the words of the first real message when no model answers", async () => {
    ask.mockRejectedValue(new Error("down"));
    expect(await titleChat(say(["hello", "please fix the build"]), "", agent, "big", { orWords: true })).toBe("Fix the build");
    expect(await titleChat(say(["please fix the build"]), "", null, null, { orWords: true })).toBe("Fix the build");
    expect(await titleChat(say(["please fix the build"]), "", agent, "big")).toBeNull();
  });
});

describe("isGreeting()", () => {
  it("tells a greeting from a request", () => {
    for (const m of ["hi", "Hello!", "hey there 👋", "Hi, how are you?", "ça va ?", "test", "👋", "hi 👋🏼", "hello ❤️", "hey 👨‍💻", "Good morning Claude"]) expect(isGreeting(m), m).toBe(true);
    for (const m of ["hi, fix the build", "test the login page", "hello world in Rust", "What is 2+2?"]) expect(isGreeting(m), m).toBe(false);
  });
});

describe("isUnnamed()", () => {
  const unnamed = (name: string | null, text: string) => isUnnamed(name, { text: text.trim(), files: [] });
  it("only counts a name the chat started with", () => {
    const first = "Explain in great detail\nthe entire history of Rome ";
    for (const name of [null, "", "New session...", "Explain in great detail\nthe entire...", first]) {
      expect(unnamed(name, first), String(name)).toBe(true);
    }
    for (const name of ["My project", "Investigating...", "Rome", "Explain", "..."]) expect(unnamed(name, first), name).toBe(false);
    expect(unnamed("Deployment", "Help with my app\n\nDeployment")).toBe(false);
    expect(unnamed("Deploy checklist", "Deploy checklist\n[ ] run migrations")).toBe(false);
  });
});

describe("userMessages()", () => {
  it("gives the text and the names of the files", () => {
    const said = (data: Record<string, unknown>) => ({ type: "user_message", data });
    expect(userMessages([said({ text: "", files: [{ name: "score.pdf" }] }), { type: "text", data: { text: "ok" } }, said({ text: " " }), said({ text: "Read it " }), said({ text: '[The user is replying to your message: "Done."]\n\nhi' }), said({ text: '[The user is replying to your message: "Done."]\n\n', files: [{ name: "a.png" }] })]))
      .toEqual([{ text: "", files: ["score.pdf"] }, { text: "Read it", files: [] }, { text: "hi", files: [] }, { text: "", files: ["a.png"] }]);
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

  it("drops control tokens a local model leaks", () => {
    expect(clean("NONE<channel|>NONE")).toBe("NONE");
    expect(clean("Sheet music to MIDI<|im_end|>")).toBe("Sheet music to MIDI");
    expect(clean("Compare a<b and b>c")).toBe("Compare a<b and b>c");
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
