import { describe, expect, it } from "vitest";
import { MARKDOWN_LIMIT, sendMarkdown, splitMarkdown } from "./markdown.js";
import type { SlackMessage, SlackService } from "./slack-service.js";

const WEATHER = [
  "It's about **41°F**.", "",
  "| | High/Low | Conditions |", "|---|---|---|",
  "| **Tonight** | Low 29°F | Mostly cloudy |", "",
  "- **Flood Watch:** until Tuesday", "",
  "Sources: [Open-Meteo](https://open-meteo.com)",
].join("\n");

function fakeSlack(refuse?: (m: SlackMessage) => string | undefined) {
  const posted: SlackMessage[] = [];
  const sendMessage = async (_token: string, m: SlackMessage) => {
    const error = refuse?.(m);
    if (error) throw new Error(`Slack API error: ${error}`);
    posted.push(m);
    return { ts: `${posted.length}` };
  };
  return { posted, slack: { sendMessage } as unknown as SlackService };
}
const to = { channel: "C", thread_ts: "1.0" };

describe("sendMarkdown", () => {
  it("leaves tables and lists to Slack, without link previews", async () => {
    const { posted, slack } = fakeSlack();
    expect(await sendMarkdown(slack, "t", to, WEATHER)).toEqual(["1"]);
    expect(posted[0]).toMatchObject({ ...to, blocks: [{ type: "markdown", text: WEATHER }], unfurl_links: false, unfurl_media: false });
    expect(posted[0].text).toContain("•   ");
    expect(posted[0].text).toContain("<https://open-meteo.com|Open-Meteo>");
  });

  it("sends plain text when Slack refuses the block", async () => {
    const { posted, slack } = fakeSlack((m) => (m.blocks ? "invalid_blocks" : undefined));
    await sendMarkdown(slack, "t", to, `${WEATHER}\n\n${"word ".repeat(1500)}`);
    expect(posted.length).toBeGreaterThan(1);
    expect(posted.every((m) => !m.blocks && m.text.length <= 4000 && m.unfurl_links === false)).toBe(true);
    expect(posted.map((m) => m.text).join(" ").match(/word/g)).toHaveLength(1500);
  });

  it("doesn't send twice after another error", async () => {
    let calls = 0;
    const { slack } = fakeSlack(() => { calls++; return "ratelimited"; });
    await expect(sendMarkdown(slack, "t", to, "hi")).rejects.toThrow("ratelimited");
    expect(calls).toBe(1);
  });
});

describe("splitMarkdown", () => {
  it("cuts a long answer between paragraphs and loses nothing", () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${"x".repeat(400)}`);
    const out = splitMarkdown(paragraphs.join("\n\n"));
    expect(out.length).toBeGreaterThan(1);
    expect(out.every((m) => m.length <= MARKDOWN_LIMIT)).toBe(true);
    expect(out.join("\n\n").split("\n\n")).toEqual(paragraphs);
  });

  it("repeats the header of a table over Slack's 100 rows", () => {
    const rows = Array.from({ length: 150 }, (_, i) => `| ${i} | a |`);
    const text = ["Intro", "", "| n | v |", "|---|:-:|", ...rows].join("\n");
    const lines = splitMarkdown(text).join("\n\n").split("\n");
    expect(lines.filter((l) => l === "| n | v |")).toHaveLength(2);
    expect(lines.filter((l) => /^\| \d/.test(l))).toEqual(rows);
  });

  it("closes and reopens a long code block, blank lines and pipes included", () => {
    const code = Array.from({ length: 900 }, (_, i) => (i % 9 ? `line | ${i} ${"y".repeat(10)}` : ""));
    const out = splitMarkdown(["```sh", ...code, "```"].join("\n"));
    expect(out.length).toBeGreaterThan(1);
    for (const m of out) {
      expect(m.length).toBeLessThanOrEqual(MARKDOWN_LIMIT);
      expect(m.startsWith("```sh\n") && m.endsWith("\n```")).toBe(true);
    }
    expect(out.flatMap((m) => m.split("\n").slice(1, -1))).toEqual(code);
  });

  it("cuts a line longer than a message", () => {
    const out = splitMarkdown("z".repeat(25_000));
    expect(out.every((m) => m.length <= MARKDOWN_LIMIT)).toBe(true);
    expect(out.join("").match(/z/g)).toHaveLength(25_000);
  });
});
