import { useEffect, useState } from "react";

type Katex = typeof import("katex").default;
let katex: Katex | undefined;
let loading: Promise<void> | undefined;

/** KaTeX and its fonts are only fetched by a page that shows a formula. */
function loadKatex(): Promise<void> {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([m]) => { katex = m.default; },
    (err) => { loading = undefined; throw err; },
  );
  return loading;
}

/** An answer renders again with every word that streams in; its formulas don't have to. */
const rendered = new Map<string, string | null>();

function render(tex: string, display: boolean): string | null {
  if (!katex) return null;
  const key = `${display}${tex}`;
  let html = rendered.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: "ignore", trust: false, maxSize: 20 });
    } catch {
      html = null;
    }
    if (rendered.size > 500) rendered.clear();
    rendered.set(key, html);
  }
  return html;
}

/** A formula, or its source when it has a mistake. */
export function MathFormula({ tex, display }: { tex: string; display: boolean }) {
  const [, setReady] = useState(!!katex);
  useEffect(() => {
    if (katex) return;
    let shown = true;
    loadKatex().then(() => shown && setReady(true), () => {});
    return () => { shown = false; };
  }, []);

  const html = render(tex, display);
  const Tag = display ? "div" : "span";
  const style = display ? { overflowX: "auto", overflowY: "hidden", margin: "0.75em 0", padding: "2px 0" } as const : undefined;
  if (html === null) {
    return <Tag style={{ ...style, fontFamily: "var(--vz-font-mono)", fontSize: "0.9em", whiteSpace: display ? "pre-wrap" : undefined }}>{tex}</Tag>;
  }
  return <Tag style={style} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** What remark-math makes of a formula: `<code class="language-math math-inline">`, or `math-display` in a `<pre>`. */
export function mathOf(className: string | undefined, children: React.ReactNode): React.ReactElement | null {
  if (!className?.split(" ").includes("language-math")) return null;
  const display = !className.includes("math-inline");
  return <MathFormula tex={String(children ?? "").trim()} display={display} />;
}
