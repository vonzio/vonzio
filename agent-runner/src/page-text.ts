import TurndownService from "turndown";
// @ts-expect-error its type file declares nothing
import domino from "@mixmark-io/domino";

/** Never part of what a reader sees. */
const NOISE = "script, style, noscript, template, svg, iframe, canvas, object, embed, link, meta, img, picture, video, audio, [hidden]";

export interface PageText {
  title: string;
  /** The page's main part first, then what surrounds it. */
  text: string;
  /** How much its main part says, or all of it when none is marked. */
  prose: number;
}

/** The readable text of an HTML page, as markdown. */
export function pageText(html: string, url: string): PageText {
  const doc = domino.createDocument(html, true) as Document;
  const title = clean(doc.querySelector("title")?.textContent ?? "");
  doc.querySelectorAll(NOISE).forEach((n) => n.parentNode?.removeChild(n));

  const markdown = converter(url);
  const read = (n: Element | null) => (n ? tidy(markdown.turndown(n as unknown as TurndownService.Node)) : "");

  // Menus often come first and are long, so the main part goes ahead of them.
  const main = doc.querySelector("main, [role=main]") ?? onlyArticle(doc);
  main?.querySelectorAll("nav, [role=navigation]").forEach((n) => n.parentNode?.removeChild(n));
  const mainText = read(main);
  main?.parentNode?.removeChild(main);
  const rest = read(doc.body);
  const text = [mainText, rest].filter(Boolean).join("\n\n");
  return { title, text, prose: proseLength(main ? mainText : text) };
}

/** How much a page says, leaving out link targets and markup. */
function proseLength(text: string): number {
  return text.replace(/\]\([^)]*\)/g, "").replace(/[\s*_#>|[\]-]+/g, " ").trim().length;
}

function onlyArticle(doc: Document): Element | null {
  const articles = doc.querySelectorAll("article");
  return articles.length === 1 ? articles[0] : null;
}

function converter(base: string): TurndownService {
  const t = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  t.addRule("link", {
    filter: "a",
    replacement: (content, node) => {
      const label = clean(content);
      const href = shortLink((node as unknown as Element).getAttribute("href"), base);
      return !label ? "" : href ? `[${label}](${href})` : label;
    },
  });
  // Tables as rows of cells: enough to read, without the padding.
  t.addRule("cell", { filter: ["td", "th"], replacement: (content) => ` ${clean(content)} |` });
  t.addRule("row", { filter: "tr", replacement: (content) => (content.replace(/[\s|]/g, "") ? `\n|${content}` : "") });
  return t;
}

/** Links on the same site as a path, others in full; none for in-page jumps. */
function shortLink(href: string | null, base: string): string | null {
  if (!href || href.startsWith("#")) return null;
  try {
    const page = new URL(base);
    const u = new URL(href, page);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.origin !== page.origin) return u.href;
    return u.pathname === page.pathname && u.search === page.search ? null : u.pathname + u.search;
  } catch {
    return null;
  }
}

function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function tidy(markdown: string): string {
  return markdown
    .replace(/[ \t\u00a0]+$/gm, "")
    .replace(/^(\s*[-*]) +/gm, "$1 ")
    .replace(/^\s*[-*]\s*$/gm, "")
    .replace(/\n{2,}(?=\s*- )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
