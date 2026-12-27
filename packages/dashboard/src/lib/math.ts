// Finds LaTeX in Markdown and rewrites it to the two forms remark-math reads:
// `$$x$$` inside a line, and `$$` on lines of their own for display math.
// Models also write \[x\], \(x\), $x$ and one-line $$x$$ paragraphs.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

/** Options for remark-math: a single `$` is decided here, since it is mostly a price. */
export const MATH_OPTIONS = { singleDollarTextMath: false } as const;

/** `$x$`, `$2$`, `$P(x)$`, `$a = b$`, `$n - 1$`; not `$5M and 10$`. */
const looksLikeMath = (tex: string) =>
  !/\s/.test(tex) || (!/^\d[\d.,]*[a-z]?\s+[a-z]{2,}\b/i.test(tex) && (/[\\^_=<>+]/.test(tex) || !/[a-z]{2,}/i.test(tex)));

/** Code and link addresses, in order: what the Markdown parser says they are. */
function untouchable(markdown: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const add = (from?: number, to?: number) => {
    if (from !== undefined && to !== undefined && to > from) ranges.push([from, to]);
  };
  // Not recursive: quotes in quotes can go thousands deep.
  const nodes: Nodes[] = [fromMarkdown(markdown)];
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === "code" || node.type === "inlineCode" || node.type === "definition" || node.type === "image") add(start, end);
    // Of `[text](address)` only what follows the text; of `<address>` all of it.
    if (node.type === "link") add(start !== undefined && markdown[start] !== "[" ? start : (node.children.at(-1)?.position?.end.offset ?? start), end);
    if ("children" in node) for (const child of node.children) nodes.push(child);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/**
 * Where the formula that opens before `from` ends, or -1. It stops at a blank
 * line, and where another of its kind opens, so that a text full of openings is
 * still read about once: this runs with every piece of an answer that streams in.
 */
function findClose(text: string, from: number, to: number, close: "$$" | "\\]" | "\\)"): number {
  const reopen = close === "\\]" ? "\\[" : close === "\\)" ? "\\(" : null;
  for (let i = from; i < to - 1; i++) {
    const c = text[i];
    if (c === "\\") {
      const pair = text.slice(i, i + 2);
      if (pair === close) return i;
      if (pair === reopen) return -1;
      i++;
    } else if (c === "$" && close === "$$" && text[i + 1] === "$") {
      return i;
    } else if (c === "\n") {
      let j = i + 1;
      while (j < to && (text[j] === " " || text[j] === "\t" || text[j] === ">")) j++;
      if (j >= to || text[j] === "\n") return -1;
      i = j - 1;
    }
  }
  return -1;
}

export function normalizeMath(source: string): string {
  if (!/\$|\\[[(]/.test(source)) return source;
  const text = source.replace(/\r\n?/g, "\n");
  let out = "";
  let copied = 0;
  let lineStart = 0;
  /** Where the last formula in a line ended: a `$` right after it would join its `$$`. */
  let mathEnd = -1;
  /** Where the last backslash escape ended. */
  let escapedTo = -1;
  const replace = (from: number, to: number, by: string) => {
    out += text.slice(copied, from) + by;
    copied = to;
  };

  const formula = (from: number, to: number, tex: string, canStandAlone: boolean) => {
    // A longer beginning of a line is not just quote marks and a bullet.
    const before = from - lineStart > 100 ? "x" : text.slice(lineStart, from);
    let next = to;
    while (text[next] === " " || text[next] === "\t") next++;
    const alone = canStandAlone
      && /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?$/.test(before)
      && (next >= text.length || text[next] === "\n");
    // Only the marks of the quote it is in: `>` may also be part of the formula.
    const depth = (/^(?:[ \t]*>)*/.exec(text.slice(lineStart, Math.min(from, lineStart + 100)))?.[0].match(/>/g) ?? []).length;
    const marks = new RegExp(`^(?:[ \\t]*>){0,${depth}}`);
    const lines = tex.split("\n").map((l, i) => (i ? l.replace(marks, "") : l).trim()).filter(Boolean);
    if (alone) {
      // The following lines stay in the same quote or list item.
      replace(from, to, ["$$", ...lines, "$$"].join(`\n${before.replace(/[^\s>]/g, " ")}`));
    } else {
      const body = lines.join(" ");
      const pad = body.startsWith("$") || body.endsWith("$") ? " " : "";
      if (text[from - 1] === "$" && copied < from && escapedTo !== from) replace(from - 1, from, "\\$");
      // Two formulas that touch would share one `$$$$`.
      replace(from, to, `${mathEnd === from ? "\u200b" : ""}$$${pad}${body}${pad}$$`);
      mathEnd = to;
    }
    if (tex.includes("\n")) lineStart = text.lastIndexOf("\n", to - 1) + 1;
  };

  const scan = (start: number, end: number) => {
    let i = start;
    while (i < end) {
      const c = text[i];
      const next = i + 1 < end ? text[i + 1] : "";
      if (c === "\n") {
        lineStart = ++i;
      } else if (c === "\\" || (c === "$" && next === "$")) {
        const close = c === "$" ? "$$" : next === "[" ? "\\]" : next === "(" ? "\\)" : null;
        const at = close ? findClose(text, i + 2, end, close) : -1;
        const tex = at < 0 ? "" : text.slice(i + 2, at);
        if (tex.trim()) {
          formula(i, at + 2, tex, close !== "\\)");
          i = at + 2;
        } else {
          // Never closed, or not yet: as text, it can't swallow the rest of the answer.
          if (c === "$") replace(i, i + 2, "\\$\\$");
          i += next === "\n" ? 1 : 2;
          if (c === "\\") escapedTo = i;
        }
      } else if (c === "$") {
        let close = i + 1;
        while (close < end && text[close] !== "$" && text[close] !== "\n") close += text[close] === "\\" && text[close + 1] !== "\n" ? 2 : 1;
        const tex = text.slice(i + 1, close);
        if (
          close < end && text[close] === "$" && tex && !/^\s|\s$|\\[([]/.test(tex)
          && !/\w/.test(text[i - 1] ?? "") && !/[\w$({]/.test(text[close + 1] ?? "") && looksLikeMath(tex)
        ) {
          formula(i, close + 1, tex, false);
          i = close + 1;
        } else {
          if (mathEnd === i) replace(i, i + 1, "\\$");
          i++;
        }
      } else i++;
    }
  };

  let at = 0;
  for (const [from, to] of untouchable(text)) {
    if (from < at) continue;
    scan(at, from);
    const newline = text.slice(from, to).lastIndexOf("\n");
    if (newline >= 0) lineStart = from + newline + 1;
    at = to;
  }
  scan(at, text.length);
  return out + text.slice(copied);
}
