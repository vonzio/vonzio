// Finds LaTeX in Markdown and rewrites it to the two forms remark-math reads:
// `$$x$$` inside a line, and `$$` on lines of their own for display math.
// Models also write \[x\], \(x\), $x$ and one-line $$x$$ paragraphs.

/** Options for remark-math: a single `$` is decided here, since it is mostly a price. */
export const MATH_OPTIONS = { singleDollarTextMath: false } as const;

const CODE = String.raw`(?:^|\n)[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?<fence>${"`"}{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t>]*\k<fence>[${"`"}~]*[ \t]*(?=\n|$)|$)|$)|(?<!${"`"})(?<ticks>${"`"}+)(?!${"`"})[\s\S]*?(?<!${"`"})\k<ticks>(?!${"`"})`;
// A formula stops at a blank line, or where another one opens: a chat is
// normalized with every piece that streams in, so no search may run to its end.
// `\\\\[4pt]`, a row's spacing, opens nothing.
const tex = (opens: string) => String.raw`(?:(?!\n[ \t>]*\n${opens})[\s\S])+?`;
const TEX = tex("");
const IN_BRACKETS = tex(String.raw`|(?<!\\)\\\[`);
const IN_PARENS = tex(String.raw`|(?<!\\)\\\(`);
const MATH = String.raw`\$\$(?<dollars>${TEX})\$\$|\\\[(?<brackets>${IN_BRACKETS})\\\]|\\\((?<parens>${IN_PARENS})\\\)|(?<![\w$])\$(?<single>[^\s$](?:[^$\n]*[^\s$\\])?)\$(?![\w$])`;
const TOKENS = new RegExp(String.raw`(?<code>${CODE})|(?<skip>\\[\\$]|\]\([^()\s]*\))|${MATH}|(?<open>\$\$)`, "g");

/** Nothing more on the line. */
const REST = /[ \t]*(?:\n|$)/y;

/** `$x$`, `$2$`, `$P(x)$`, `$a = b$`, `$n - 1$`; not `$5M and 10$`. */
const looksLikeMath = (tex: string) =>
  !/\s/.test(tex) || (!/^\d[\d.,]*[a-z]?\s+[a-z]{2,}\b/i.test(tex) && (/[\\^_=<>+]/.test(tex) || !/[a-z]{2,}/i.test(tex)));

/** Where the lines of indented code blocks start; in a list item, such lines are its text. */
function indentedCode(markdown: string): Set<number> {
  const starts = new Set<number>();
  if (!/^(?: {4}|\t)/m.test(markdown)) return starts;
  let code = true;
  let inText = false;
  let at = 0;
  for (const line of markdown.split("\n")) {
    if (!line.trim()) inText = false;
    else if (/^(?: {4}|\t)/.test(line)) {
      if (code && !inText) starts.add(at);
    } else {
      code = !/^\s|^(?:[-*+]|\d+[.)])\s/.test(line);
      inText = true;
    }
    at += line.length + 1;
  }
  return starts;
}

export function normalizeMath(markdown: string): string {
  if (!/\$|\\[[(]/.test(markdown)) return markdown;
  const code = indentedCode(markdown);
  let lineStart = 0;
  let seen = 0;
  return markdown.replace(TOKENS, (match, ...args) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const offset = args.at(-3) as number;
    if (groups.code !== undefined || groups.skip !== undefined) return match;
    // Never closed, or not yet: as text, it can't swallow the rest of the answer.
    if (groups.open !== undefined) return "\\$\\$";
    const newline = markdown.slice(seen, offset).lastIndexOf("\n");
    if (newline >= 0) lineStart = seen + newline + 1;
    seen = offset;
    if (code.has(lineStart)) return match;
    if (groups.single !== undefined) return looksLikeMath(groups.single) ? `$$${groups.single}$$` : match;

    const tex = groups.dollars ?? groups.brackets ?? groups.parens ?? "";
    if (!tex.trim()) return match;
    const before = markdown.slice(lineStart, offset);
    REST.lastIndex = offset + match.length;
    const alone = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?$/.test(before) && REST.test(markdown);
    const lines = tex.split("\n").map((l) => (before.includes(">") ? l.replace(/^[ \t]*>/, "") : l).trim()).filter(Boolean);
    if (groups.parens !== undefined || !alone) return `$$${lines.join(" ")}$$`;
    // The following lines stay in the same quote or list item.
    const indent = before.replace(/[^\s>]/g, " ");
    return ["$$", ...lines, "$$"].join(`\n${indent}`);
  });
}
