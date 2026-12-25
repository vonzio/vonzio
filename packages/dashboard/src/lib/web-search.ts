export interface WebLink {
  title: string;
  url: string;
  snippet?: string;
}

export interface WebResults {
  links: WebLink[];
  /** What came with the links, or instead of them. */
  text: string[];
  seconds?: number;
}

/** What a WebSearch or WebFetch call returned, ready to show. */
export function parseWebResults(output?: string): WebResults {
  if (!output) return { links: [], text: [] };
  const page = output.match(/^Page: (.*)\nURL: (\S+)\n([\s\S]*)$/);
  if (page) {
    const text = page[3].replace(/^What follows comes from the web page\..*$/m, "").trim();
    return { links: [{ title: page[1], url: page[2] }], text: text ? [text] : [] };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(output);
  } catch {
    // Long outputs arrive cut off: keep the links that are complete.
    return { links: linksIn(output), text: [] };
  }
  if (!parsed || typeof parsed !== "object") return { links: [], text: [] };

  const links: WebLink[] = [];
  const text: string[] = [];
  const collect = (item: unknown): void => {
    if (typeof item === "string") {
      if (item.trim()) text.push(item.trim());
    } else if (Array.isArray(item)) {
      item.forEach(collect);
    } else if (item && typeof item === "object") {
      const r = item as Record<string, unknown>;
      if (typeof r.url === "string") {
        links.push({ title: typeof r.title === "string" && r.title ? r.title : r.url, url: r.url });
      } else {
        collect(r.content ?? r.text ?? r.title);
      }
    }
  };
  collect(parsed.results ?? parsed.content ?? parsed.result);

  // The same results again as a numbered list, with an excerpt of each page.
  const rest = text.filter((t) => {
    const excerpts = numberedList(t);
    if (!excerpts) return true;
    for (const e of excerpts) {
      const link = links.find((l) => l.url === e.url);
      if (link) link.snippet ??= e.snippet;
      else links.push(e);
    }
    return false;
  });

  const seconds = typeof parsed.durationSeconds === "number" ? parsed.durationSeconds
    : typeof parsed.durationMs === "number" ? parsed.durationMs / 1000 : undefined;
  return { links, text: rest, seconds };
}

/** `1. Title`, the URL and maybe an excerpt, each on its line. Null if anything else is in there. */
function numberedList(text: string): WebLink[] | null {
  const items: WebLink[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const m = block.trim().match(/^\d+\. (.+)\n\s*(https?:\/\/\S+)(?:\n\s*([\s\S]+))?$/);
    if (!m) return null;
    items.push({ title: m[1], url: m[2], snippet: m[3]?.trim() });
  }
  return items;
}

function linksIn(json: string): WebLink[] {
  const links: WebLink[] = [];
  for (const [, title, url] of json.matchAll(/"title":\s*("(?:[^"\\]|\\.)*"),\s*"url":\s*("(?:[^"\\]|\\.)*")/g)) {
    try {
      links.push({ title: JSON.parse(title), url: JSON.parse(url) });
    } catch { /* not a link after all */ }
  }
  return links;
}

/** The site a link goes to, or null for anything that is not a web address. */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}
