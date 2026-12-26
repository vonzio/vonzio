// Finds LaTeX in Markdown and rewrites it to the two forms remark-math reads:
// `$$x$$` inside a line, and `$$` on lines of their own for display math.
// Models also write \[x\], \(x\), $x$ and one-line $$x$$ paragraphs.

/** Options for remark-math: a single `$` is decided here, since it is mostly a price. */
export const MATH_OPTIONS = { singleDollarTextMath: false } as const;

const CODE = String.raw`(?:^|\n)[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?<fence>${"`"}{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t>]*\k<fence>[${"`"}~]*[ \t]*(?=\n|$)|$)|$)|(?<!${"`"})(?<ticks>${"`"}+)(?!${"`"})[\s\S]*?(?<!${"`"})\k<ticks>(?!${"`"})`;
// None of these crosses a blank line.
const TEX = String.raw`(?:(?!\n[ \t>]*\n)[\s\S])+?`;
const MATH = String.raw`\$\$(?<dollars>${TEX})\$\$|\\\[(?<brackets>${TEX})\\\]|\\\((?<parens>${TEX})\\\)|(?<![\w$])\$(?<single>[^\s$](?:[^$\n]*[^\s$\\])?)\$(?![\w$])`;
const TOKENS = new RegExp(String.raw`(?<code>${CODE})|(?<skip>\\[\\$]|\]\([^)\s]*\))|${MATH}|(?<open>\$\$)`, "g");

/** `$x$`, `$2$`, `$P(x)$`, `$a = b$`, `$n - 1$`; not `$5M and 10$`. */
const looksLikeMath = (tex: string) =>
  !/\s/.test(tex) || (!/^\d[\d.,]*[a-z]?\s+[a-z]{2,}\b/i.test(tex) && (/[\\^_=<>+]/.test(tex) || !/[a-z]{2,}/i.test(tex)));

export function normalizeMath(markdown: string): string {
  if (!/\$|\\[[(]/.test(markdown)) return markdown;
  return markdown.replace(TOKENS, (match, ...args) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const offset = args.at(-3) as number;
    if (groups.code !== undefined || groups.skip !== undefined) return match;
    // Never closed, or not yet: as text, it can't swallow the rest of the answer.
    if (groups.open !== undefined) return "\\$\\$";
    if (groups.single !== undefined) return looksLikeMath(groups.single) ? `$$${groups.single}$$` : match;

    const tex = groups.dollars ?? groups.brackets ?? groups.parens ?? "";
    if (!tex.trim()) return match;
    const before = markdown.slice(markdown.lastIndexOf("\n", offset - 1) + 1, offset);
    const after = markdown.slice(offset + match.length).split("\n", 1)[0];
    const alone = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?$/.test(before) && !after.trim();
    const lines = tex.split("\n").map((l) => (before.includes(">") ? l.replace(/^[ \t]*>/, "") : l).trim()).filter(Boolean);
    if (groups.parens !== undefined || !alone) return `$$${lines.join(" ")}$$`;
    // The following lines stay in the same quote or list item.
    const indent = before.replace(/[^\s>]/g, " ");
    return ["$$", ...lines, "$$"].join(`\n${indent}`);
  });
}
