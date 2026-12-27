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
    const sent: string[] = [];
    await sendMarkdown(slack, "t", to, WEATHER, (ts) => { sent.push(ts); });
    expect(sent).toEqual(["1"]);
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

  it("reports what was sent before a later message failed", async () => {
    const { slack, posted } = fakeSlack(() => (posted.length ? "ratelimited" : undefined));
    const sent: string[] = [];
    await expect(sendMarkdown(slack, "t", to, "p ".repeat(6_000), (ts) => { sent.push(ts); })).rejects.toThrow("ratelimited");
    expect(sent).toEqual(["1"]);
  });

  it("keeps a table's text short when it has one wide cell", async () => {
    const { posted, slack } = fakeSlack((m) => (m.blocks ? "invalid_blocks" : undefined));
    await sendMarkdown(slack, "t", to, `| h |\n|---|\n| ${"w".repeat(1_000)} |\n${"| a |\n".repeat(49)}`);
    const text = posted.map((m) => m.text).join("\n");
    expect(text.length).toBeLessThan(4_000);
    expect(text.match(/^\| a \|$/gm)).toHaveLength(49);
  });
});

describe("a text Slack takes in its older format", () => {
  const fallback = async (markdown: string) => {
    const { posted, slack } = fakeSlack((m) => (m.blocks ? "invalid_blocks" : undefined));
    await sendMarkdown(slack, "t", to, markdown);
    expect(posted.every((m) => m.text.length <= 4_000)).toBe(true);
    return posted.map((m) => m.text).join("\n");
  };

  it("stays within the limit after its bullets are converted", async () => {
    expect((await fallback("- a\n".repeat(975))).match(/•/g)).toHaveLength(975);
  });

  it("keeps the cells and the code as they are", async () => {
    expect((await fallback(`| h |\n|---|\n| ${"w".repeat(1_000)} |\n${"| ---- |\n".repeat(49)}`)).match(/^\| -{4} \|$/gm)).toHaveLength(49);
    expect(await fallback(`\`\`\`\n| a    b ---- |\n${"x\n".repeat(500)}\`\`\``)).toContain("| a    b ---- |");
  });
});

it("doesn't let a quoted <!channel> notify everyone", async () => {
  const { posted, slack } = fakeSlack();
  await sendMarkdown(slack, "t", to, "They wrote <!channel> and <!subteam^S1>. <!-- note -->");
  await sendMarkdown(slack, "t", to, "[click](!channel) ![](!here) [team](!subteam^S1)");
  expect(JSON.stringify(posted)).not.toMatch(/<!(channel|here|subteam)/);
});

it("shortens the text beside a block, which has the whole answer", async () => {
  const { posted, slack } = fakeSlack();
  await sendMarkdown(slack, "t", to, "&".repeat(9_000));
  expect(posted).toHaveLength(1);
  expect(posted[0].text.length).toBeLessThanOrEqual(4_000);
  expect(JSON.stringify(posted[0].blocks)).toContain("&".repeat(9_000));
});

describe("splitMarkdown", () => {
  it("counts rows written without a |, up to the next block", () => {
    const out = splitMarkdown(`| h |\n|---|\n${"value\n".repeat(150)}- after`);
    expect(out).toHaveLength(2);
    expect(out[1].startsWith("| h |\n|---|\nvalue")).toBe(true);
    expect(out[1].endsWith("value\n\n- after")).toBe(true);
    expect(splitMarkdown(`| h |\n|---|\n${"<https://example.com>\n".repeat(100)}`)).toHaveLength(2);
    expect(splitMarkdown(`| h |\n|---|\n${"| a |\n".repeat(120)}- \`a | b\``)[1].endsWith("| a |\n\n- `a | b`")).toBe(true);
  });

  it("knows a code block from code inside a line", () => {
    const text = `\`\`\`foo\`\`\` is code\n\n${"word ".repeat(3_000)}`;
    expect(splitMarkdown(text).join("").match(/```/g)).toHaveLength(2);
  });

  it("stays fast on a line of spaces", () => {
    const start = performance.now();
    splitMarkdown(`a|b\n|---${" ".repeat(50_000)}x|`);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("sends a table as plain lines when a row or its header fills a message", () => {
    for (const table of [`| k | v |\n|---|---|\n| name | ${"z".repeat(10_000)} |\n| a | b |`, `| ${"x".repeat(12_001)} |\n|---|\n| val |`]) {
      const out = splitMarkdown(table);
      expect(out.length).toBeLessThanOrEqual(3);
      expect(out.every((m) => m.length <= MARKDOWN_LIMIT)).toBe(true);
      expect(out.join("").replace(/\n/g, "")).toBe(table.replace(/\n\|[-|]+\|(?=\n)/, "").replace(/\n/g, ""));
    }
  });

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
    const out = splitMarkdown(text);
    expect(out).toHaveLength(2);
    for (const m of out) expect(m.match(/^\| (n|\d+) /gm)!.length).toBeLessThanOrEqual(100);
    const lines = out.join("\n\n").split("\n");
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
