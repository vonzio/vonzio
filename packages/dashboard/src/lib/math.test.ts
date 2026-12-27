import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownContent } from "../components/ChatCore.js";
import { normalizeMath } from "./math.js";

const same = (text: string) => expect(normalizeMath(text)).toBe(text);

describe("normalizeMath", () => {
  it("shows a formula on its own line as display math", () => {
    const tex = String.raw`N_4=\frac{2^{30}-64}{7}=153,391,680`;
    const block = `So:\n\n$$\n${tex}\n$$\n\nDone.`;
    expect(normalizeMath(`So:\n\n$$${tex}$$\n\nDone.`)).toBe(block);
    expect(normalizeMath(`So:\n\n\\[${tex}\\]\n\nDone.`)).toBe(block);
    expect(normalizeMath(`So:\n\n\\[\n${tex}\n\\]\n\nDone.`)).toBe(block);
    expect(normalizeMath(block)).toBe(block);
  });

  it("keeps the spacing between rows", () => {
    expect(normalizeMath("\\[a \\\\[4pt] b\\]")).toBe("$$\na \\\\[4pt] b\n$$");
  });

  it("keeps a formula in its sentence, list item or quote", () => {
    expect(normalizeMath("where \\(x^2\\) and $n$ and $a = b$.")).toBe("where $$x^2$$ and $$n$$ and $$a = b$$.");
    expect(normalizeMath("- \\[x\\]\n- b")).toBe("- $$\n  x\n  $$\n- b");
    expect(normalizeMath("> \\[\n> x\n> \\]")).toBe("> $$\n> x\n> $$");
  });

  it("takes short formulas between single dollars", () => {
    expect(normalizeMath("of $x^s$ in $P(x)$ is $0$, each $2$, $n - 1$, $\\equiv 4 \\pmod 7$."))
      .toBe("of $$x^s$$ in $$P(x)$$ is $$0$$, each $$2$$, $$n - 1$$, $$\\equiv 4 \\pmod 7$$.");
    expect(normalizeMath("It costs $5 and the odds are $0$.")).toBe("It costs $5 and the odds are $$0$$.");
  });

  it("leaves prices and shell variables alone", () => {
    same("It costs $5 and $10, or $5-$10, or US$5 (CA$7).");
    same("Between $5M and 10$ a year, $20/month + $3.");
    same("Set $HOME and $PATH, or $HOME/$USER.");
    same("Escaped \\$x^2\\$ stays.");
    same("PATH=$HOME/bin:${PATH} on ${HOST}:${PORT} as $HOME/$(whoami), $5 (${USD})");
  });

  it("leaves code alone", () => {
    same("Run `echo $$ $x^2$ \\(a\\)` now");
    same("```sh\necho $$x$$\n\n\\[ -f a \\]\n```\n");
    same("- item\n  ```\n  $$x$$\n  ```");
    same("```\nstill streaming $$x$$");
    same("\n    \\(x\\)");
    same("    echo $$");
    same("- item\n\n        $x$");
    same("Don`t.\n\n```sh\necho `id`\necho $x$\n```");
    same("<https://example.com/$x$> and <https://example.com/$$>");
    same("$5\\\n+10$");
    same("[file](https://example.com/$x$(draft)) and ![p](a$x$b)");
    same("Like so:\n\n    $$x$$\n\n    \\(y\\)\n");
    expect(normalizeMath("1. Item\n\n    \\(x\\)")).toBe("1. Item\n\n    $$x$$");
  });

  it("isn't thrown off by what only looks like a code block", () => {
    expect(normalizeMath("```foo``` and $x^2$\n\n\\[y^2\\]")).toBe("```foo``` and $$x^2$$\n\n$$\ny^2\n$$");
    expect(normalizeMath("Don`t.\n\n```sh\necho `id`\n```\n\n\\[a+b\\]")).toContain("$$\na+b\n$$");
  });

  it("reads Windows line ends and nested quotes", () => {
    expect(normalizeMath("```js\r\nx\r\n```\r\n\r\n\\[a + b\\]\r\n")).toBe("```js\nx\n```\n\n$$\na + b\n$$\n");
    expect(normalizeMath("> > \\[\n> > x + y\n> > \\]")).toBe("> > $$\n> > x + y\n> > $$");
  });

  it("keeps a formula's own dollar signs apart from its delimiters", () => {
    expect(normalizeMath("It is \\(5\\$\\).")).toBe("It is $$ 5\\$ $$.");
    expect(normalizeMath("It costs $\\(x + 1\\)$ now")).toBe("It costs \\$$$x + 1$$\\$ now");
    expect(normalizeMath("It costs \\$\\(x\\), or \\$$y$")).toBe("It costs \\$$$x$$, or \\$$$y$$");
    expect(normalizeMath("\\(f\\)\\((x)\\)$y$")).toBe("$$f$$\u200b$$(x)$$\u200b$$y$$");
  });

  it("keeps a formula's own > in a quote", () => {
    expect(normalizeMath("> It is \\(>0\\).")).toBe("> It is $$>0$$.");
    expect(normalizeMath("> \\[\n> x\n> > 0\n> \\]")).toBe("> $$\n> x\n> > 0\n> $$");
  });

  it("doesn't let an unclosed $$ take the rest of the answer", () => {
    expect(normalizeMath("$$\nx = 1\n\nThe end")).toBe("\\$\\$\nx = 1\n\nThe end");
  });

  it("stays fast on text full of openings", () => {
    const start = performance.now();
    for (const s of ["\\[a ", "\\\\\\[", "\\\\\\(", "`\\(x\\) `", "$$a ", "\\(", "\\(x\\) ", "](", "$$ a\n\n", "`", "``` ", "$a ", "$x", "    $x$\n"]) normalizeMath(s.repeat(5_000));
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});

// KaTeX is loaded by the page, so here each formula is still its source.
describe("MarkdownContent", () => {
  const html = (content: string) => renderToStaticMarkup(createElement(MarkdownContent, { content }));

  it("takes formulas out of the Markdown", () => {
    const out = html("Text\n\\[a_1 * b_2 * c < d\\]\nand $x_1$ costs $5 and $6");
    expect(out).toMatch(/<div style="[^"]*">a_1 \* b_2 \* c &lt; d<\/div>/);
    expect(out).toMatch(/<span style="[^"]*">x_1<\/span> costs \$5 and \$6/);
    expect(out).not.toContain("<em>");
  });
});
