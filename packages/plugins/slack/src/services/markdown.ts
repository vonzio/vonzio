// An agent's Markdown as Slack messages. Slack's `markdown` block renders
// tables, lists and headings; `text` is what notifications and screen readers
// use, and what is sent when Slack refuses the block.
import { slackifyMarkdown } from "slackify-markdown";
import type { SlackMessage, SlackService } from "./slack-service.js";

/** Slack takes 12,000 characters of Markdown in a message, 10,000 of them in tables. */
export const MARKDOWN_LIMIT = 9_500;
/** Slack takes 100 rows in a table, header included. */
const TABLE_ROWS = 100;
const TEXT_LIMIT = 3_900;

const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

interface Part {
  /** Repeated when the part is split: a table's header, a code block's opening. */
  head: string[];
  body: string[];
  tail: string[];
  rows: number;
}

function parts(markdown: string): Part[] {
  const lines = markdown.split("\n");
  const found: Part[] = [];
  let text: string[] = [];
  const endText = () => {
    if (text.length) found.push({ head: [], body: text, tail: [], rows: Infinity });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      endText();
      const body: string[] = [];
      const closes = (l: string) => l.trim().startsWith(fence) && !l.trim().replaceAll(fence[0], "");
      while (++i < lines.length && !closes(lines[i])) body.push(lines[i]);
      found.push({ head: [line], body, tail: [lines[i] ?? fence], rows: Infinity });
    } else if (line.includes("|") && lines[i + 1]?.includes("|") && TABLE_RULE.test(lines[i + 1])) {
      endText();
      const head = [line, lines[++i]];
      const body: string[] = [];
      while (lines[i + 1]?.includes("|")) body.push(lines[++i]);
      found.push({ head, body, tail: [], rows: TABLE_ROWS - 1 });
    } else if (line.trim()) {
      text.push(line);
    } else {
      endText();
    }
  }
  endText();
  return found;
}

/** At a space when there is one in the second half, so that words stay whole. */
function cutLine(line: string, room: number): string[] {
  const out: string[] = [];
  while (line.length > room) {
    const space = line.lastIndexOf(" ", room - 1) + 1;
    const at = space > room / 2 ? space : room;
    out.push(line.slice(0, at));
    line = line.slice(at);
  }
  return [...out, line];
}

function splitPart(part: Part, limit: number): string[] {
  let { head, body, tail, rows } = part;
  const around = [...head, ...tail].join("\n").length + 3;
  // A table can't be cut inside a row, and a header that fills the message
  // can't be repeated: such a part goes out as plain lines.
  if (around > limit / 2 || (Number.isFinite(rows) && body.some((row) => row.length + around > limit))) {
    [head, body, tail, rows] = [[], [...head, ...body, ...tail], [], Infinity];
  }
  const wrap = (lines: string[]) => [...head, ...lines, ...tail].join("\n");
  const room = Math.max(limit - wrap([]).length - 2, 1);
  const out: string[] = [];
  let lines: string[] = [];
  let size = 0;
  for (const whole of body) {
    for (const line of cutLine(whole, room)) {
      if (lines.length && (size + line.length + 1 > room || lines.length >= rows)) {
        out.push(wrap(lines));
        lines = [];
        size = 0;
      }
      lines.push(line);
      size += line.length + 1;
    }
  }
  if (lines.length || !out.length) out.push(wrap(lines));
  return out;
}

/** Cuts between paragraphs where it can, and never leaves a table without its header or a code block open. */
export function splitMarkdown(markdown: string, limit = MARKDOWN_LIMIT): string[] {
  const found = parts(markdown);
  if (markdown.length <= limit && found.every((p) => p.body.length <= p.rows)) return [markdown];
  const messages: string[] = [];
  let current = "";
  for (const piece of found.flatMap((p) => splitPart(p, limit))) {
    if (current && current.length + 2 + piece.length > limit) {
      messages.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) messages.push(current);
  return messages;
}

function toText(markdown: string): string {
  const text = slackifyMarkdown(markdown).trim();
  if (text.length <= TEXT_LIMIT) return text;
  // It pads every cell to the widest one, which can make a table 40 times longer.
  return text.replace(/^\|.*$/gm, (row) => row.replace(/ {2,}/g, " ").replace(/-{4,}/g, "---"));
}

/** Sends Markdown, in several messages when it is long. `onSent` gets each one's timestamp at once: a later one may fail. */
export async function sendMarkdown(
  slack: SlackService,
  botToken: string,
  to: Pick<SlackMessage, "channel" | "thread_ts">,
  markdown: string,
  onSent: (ts: string) => void | Promise<void> = () => {},
): Promise<void> {
  // A preview card per source link would bury the answer.
  const base = { ...to, unfurl_links: false, unfurl_media: false };
  for (const message of splitMarkdown(markdown)) {
    let posted: string | undefined;
    try {
      posted = (await slack.sendMessage(botToken, {
        ...base,
        text: toText(message),
        blocks: [{ type: "markdown", text: message }],
      })).ts;
    } catch (err) {
      // Only when Slack refused the block: after any other error, it may have posted it.
      if (!/blocks/.test(String(err))) throw err;
      for (const part of splitMarkdown(message, TEXT_LIMIT)) {
        const { ts } = await slack.sendMessage(botToken, { ...base, text: toText(part) });
        await onSent(ts);
      }
    }
    if (posted !== undefined) await onSent(posted);
  }
}
