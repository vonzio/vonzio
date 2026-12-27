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

/** No backtick after the opening ones: "```a```" is code inside a line. */
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;
/** For a trimmed line. */
const TABLE_RULE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
/** `<!channel>` and the like would notify everyone, from a text the agent may only be quoting. */
const BROADCAST = /<!(?=(?:channel|here|everyone|subteam)\b)/g;

/** What ends a table without a blank line: its rows need no `|`. */
const BLOCK_START = /^\s*(?:>|#{1,6}\s|[-*+]\s|\d+[.)]\s|`{3}|~{3}|<(?:!--|\/?[a-z][\w-]*(?:[\s/>]|$))|(?:[-*_]\s*){3,}$)/i;

interface Part {
  /** Repeated when the part is split: a table's header, a code block's opening. */
  head: string[];
  body: string[];
  tail: string[];
  /** Rows per message, for a table. */
  rows: number;
}

const quiet = (text: string) => text.replace(BROADCAST, "<\u200b!");

/** A table without the line that makes it one: its rows as lines of text. */
function asLines({ head, body, tail, rows }: Part): string[] {
  if (!Number.isFinite(rows)) return [...head, ...body, ...tail];
  // A row of dashes would make a table of its neighbours.
  return [head[0], ...body.map((row) => (TABLE_RULE.test(row.trim()) ? row.replace("-", "\\-") : row))];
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
    } else if (line.includes("|") && lines[i + 1]?.includes("|") && TABLE_RULE.test(lines[i + 1].trim())) {
      endText();
      const head = [line, lines[++i]];
      const body: string[] = [];
      const isRow = (l?: string) => l !== undefined && l.trim() !== "" && (/^\s*(?:>\s*)*\|/.test(l) || !BLOCK_START.test(l));
      while (isRow(lines[i + 1])) body.push(lines[++i]);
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

function splitPart(part: Part, limit: number): Array<{ text: string; rows: number }> {
  let { head, body, tail, rows } = part;
  const around = [...head, ...tail].join("\n").length + 3;
  // A table can't be cut inside a row, and a header that fills the message
  // can't be repeated: such a part goes out as plain lines.
  if (around > limit / 2 || (Number.isFinite(rows) && body.some((row) => row.length + around > limit))) {
    [head, body, tail, rows] = [[], asLines(part), [], Infinity];
  }
  const wrap = (lines: string[]) => [...head, ...lines, ...tail].join("\n");
  const room = Math.max(limit - wrap([]).length - 2, 1);
  const out: Array<{ text: string; rows: number }> = [];
  const push = () => out.push({ text: wrap(lines), rows: Number.isFinite(rows) ? lines.length + 1 : 0 });
  let lines: string[] = [];
  let size = 0;
  for (const whole of body) {
    for (const line of cutLine(whole, room)) {
      if (lines.length && (size + line.length + 1 > room || lines.length >= rows)) {
        push();
        lines = [];
        size = 0;
      }
      lines.push(line);
      size += line.length + 1;
    }
  }
  if (lines.length || !out.length) push();
  return out;
}

/** Cuts between paragraphs where it can, and never leaves a table without its header or a code block open. */
export function splitMarkdown(markdown: string, limit = MARKDOWN_LIMIT): string[] {
  const found = parts(markdown);
  const allRows = found.reduce((n, p) => n + (Number.isFinite(p.rows) ? p.body.length + 1 : 0), 0);
  if (markdown.length <= limit && allRows <= TABLE_ROWS) return [markdown];
  const messages: string[] = [];
  let current = "";
  let rows = 0;
  for (const piece of found.flatMap((p) => splitPart(p, limit))) {
    if (current && (current.length + 2 + piece.text.length > limit || rows + piece.rows > TABLE_ROWS)) {
      messages.push(current);
      current = "";
      rows = 0;
    }
    current = current ? `${current}\n\n${piece.text}` : piece.text;
    rows += piece.rows;
  }
  if (current) messages.push(current);
  return messages;
}

/** For Slack's older format. Tables go as lines: padding every cell to the widest one can make them 40 times longer. */
function toText(markdown: string): string {
  const found = parts(markdown);
  const plain = found.some((p) => Number.isFinite(p.rows)) ? found.map((p) => asLines(p).join("\n")).join("\n\n") : markdown;
  // Once more: it makes `<!channel|x>` of `[x](!channel)`.
  return quiet(slackifyMarkdown(plain).trim());
}

/** Converting made it longer, so it is cut once more, between lines where it can. */
function cutText(text: string): string[] {
  const out: string[] = [];
  while (text.length > TEXT_LIMIT) {
    const newline = text.lastIndexOf("\n", TEXT_LIMIT);
    const at = newline > TEXT_LIMIT / 2 ? newline : TEXT_LIMIT;
    out.push(text.slice(0, at));
    text = text.slice(at).replace(/^\n+/, "");
  }
  return text ? [...out, text] : out;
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
  for (const message of splitMarkdown(quiet(markdown))) {
    // Only for notifications and screen readers here: the block has it all.
    const [summary = "", more] = cutText(toText(message));
    let posted: string | undefined;
    try {
      posted = (await slack.sendMessage(botToken, {
        ...base,
        text: more ? `${summary}…` : summary,
        blocks: [{ type: "markdown", text: message }],
      })).ts;
    } catch (err) {
      // Only when Slack refused the block: after any other error, it may have posted it.
      if (!/blocks/.test(String(err))) throw err;
      for (const part of splitMarkdown(message, TEXT_LIMIT)) {
        for (const text of cutText(toText(part))) {
          const { ts } = await slack.sendMessage(botToken, { ...base, text });
          await onSent(ts);
        }
      }
    }
    if (posted !== undefined) await onSent(posted);
  }
}
