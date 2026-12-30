/**
 * Rewrite agent-generated markdown/HTML output so that inline image
 * references actually render across surfaces (dashboard, Telegram, Slack).
 *
 * The agent saves images into its workspace and references them with
 * preview URLs the system prompt hands it (e.g.
 * `http://<container>-8765.vonz.localhost/butterfly.png`). The agent has
 * no session context and can't mint auth tokens, so the URLs come back
 * unauthenticated and the browser / Telegram / Slack can't fetch them.
 *
 * The fix is server-side: scan the agent's output, identify preview URLs
 * bound to *this* user's container, and inject a self-validating `_pvt`
 * HMAC token via the existing preview auth checker. The token works
 * without cookies — the preview proxy validates it standalone.
 *
 * Returns three views of the rewritten output:
 *   - `textWithUrls`     image markdown/HTML kept, URLs token-signed (dashboard)
 *   - `textWithoutImages` image refs stripped (Telegram/Slack relay text)
 *   - `images`           the signed URLs + alt text, for surfaces that need
 *                        out-of-band sends (Telegram sendPhoto, Slack image_url)
 */

export interface RewriteContext {
  /** Full container ID for HMAC binding (from sessionRegistry.get(session).container_id). */
  fullContainerId: string;
  /** Owner user_id — signed into the token. */
  userId: string;
  /** Preview URL template, e.g. "http://{container_id}-{port}.vonz.localhost". */
  previewUrlTemplate: string;
  /** Friendly short container name that fills the {container_id} placeholder. */
  containerName: string;
  /** Mints a self-validating `_pvt` token bound to (containerId, userId). */
  signToken: (fullContainerId: string, userId: string) => string;
}

export interface ExtractedImage {
  /** Signed URL ready to fetch (browsers / Telegram / Slack). */
  url: string;
  alt: string;
  /** The original URL the agent emitted, useful for logging/dedup. */
  originalUrl: string;
}

export interface RewrittenAgentOutput {
  textWithUrls: string;
  textWithoutImages: string;
  images: ExtractedImage[];
}

const MARKDOWN_IMG_RE = /!\[([^[\]\n]{0,1000})\]\(([^)\s]{1,2000})(?:\s+"[^"]*")?\)/g;
// Greedy on attributes but stops at the next `>`; permissive on attribute order
// so it matches `<img alt="..." src="...">` and `<img src="..." alt="...">`.
const HTML_IMG_SRC_RE = /^<img\b([^>]*?)src\s*=\s*["']([^"']+)["']([^>]*)>$/i;

/** Replace the image tags that have a `src`. The tag is found first: one pattern for both takes seconds on unclosed tags. */
function replaceHtmlImages(text: string, to: (full: string, before: string, src: string, after: string, offset: number) => string): string {
  return text.replace(/<img\b[^>]*>/gi, (tag, offset: number) => {
    const m = HTML_IMG_SRC_RE.exec(tag);
    return m ? to(tag, m[1], m[2], m[3], offset) : tag;
  });
}

/**
 * Build a regex that matches *only* the preview host bound to this user's
 * container — so we never accidentally sign tokens for arbitrary URLs
 * (wikipedia.org images, third-party CDNs).
 */
function buildHostMatcher(template: string, containerName: string): RegExp | null {
  const schemeIdx = template.indexOf("://");
  if (schemeIdx === -1) return null;
  const hostTemplate = template.slice(schemeIdx + 3).split("/")[0];
  // Escape regex specials except for the placeholders we'll substitute.
  const escaped = hostTemplate
    .split("{container_id}").join("CONTAINER")
    .split("{port}").join("PORT")
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .split("CONTAINER").join(containerName.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .split("PORT").join("\\d{4,5}");
  return new RegExp("^" + escaped + "$", "i");
}

export function rewriteAgentImages(text: string, ctx: RewriteContext): RewrittenAgentOutput {
  if (!text) return { textWithUrls: text, textWithoutImages: text, images: [] };

  const hostMatcher = buildHostMatcher(ctx.previewUrlTemplate, ctx.containerName);
  if (!hostMatcher) {
    return { textWithUrls: text, textWithoutImages: text, images: [] };
  }

  // Mint the token lazily — most messages have no images and we'd rather not
  // sign a token that ends up unused.
  let cachedToken: string | null = null;
  const tokenFor = () => {
    if (!cachedToken) cachedToken = ctx.signToken(ctx.fullContainerId, ctx.userId);
    return cachedToken;
  };

  // Dedup images by their original URL so a doubled `![]()` doesn't double-send.
  const imagesByOriginal = new Map<string, ExtractedImage>();

  const rewriteOne = (rawUrl: string, alt: string): { signed: string | null; matched: boolean } => {
    // Only a quoted `src` can have spaces in it.
    const url = rawUrl.trim().replace(/ /g, "%20");
    if (!isPreviewUrl(url, hostMatcher)) return { signed: null, matched: false };
    const signed = withToken(escapeUrl(url), tokenFor());
    if (!imagesByOriginal.has(rawUrl)) {
      imagesByOriginal.set(rawUrl, { url: signed, alt: alt || "image", originalUrl: rawUrl });
    }
    return { signed, matched: true };
  };

  // Single pass over the original text — produces both textWithUrls
  // (URLs swapped to signed) AND textWithoutImages (matched refs gone).
  let inside = insideAnother(text);
  let inCode = codeOf(text);
  const cut = cutByTag(text);
  let imageEnd = 0;
  let textWithUrls = text.replace(MARKDOWN_IMG_RE, (full, alt: string, url: string, offset: number) => {
    if (inCode(offset) || inside(offset, imageEnd) || cut(alt, offset + 2)) return full;
    const { signed, matched } = rewriteOne(url, alt);
    if (matched) imageEnd = offset + full.length;
    return matched && signed ? `![${alt}](${signed})` : full;
  });
  inside = insideAnother(textWithUrls);
  inCode = codeOf(textWithUrls);
  imageEnd = 0;
  textWithUrls = replaceHtmlImages(textWithUrls, (full, before: string, src: string, after: string, offset: number) => {
    if (inCode(offset) || inside(offset, imageEnd)) return full;
    imageEnd = offset + full.length;
    const altMatch = full.match(/alt\s*=\s*["']([^"']*)["']/i);
    const alt = altMatch ? altMatch[1] : "image";
    const { signed, matched } = rewriteOne(src, alt);
    return matched && signed ? `<img${before}src="${signed}"${after}>` : full;
  });

  // textWithoutImages comes from the ORIGINAL text — we match on the raw
  // (pre-normalization) URLs we already collected and strip whatever the
  // regex finds whose URL is in our originalUrl set.
  const originalUrlSet = new Set(imagesByOriginal.keys());
  inCode = codeOf(text);
  let textWithoutImages = text.replace(MARKDOWN_IMG_RE, (full, alt: string, url: string, offset: number) => {
    if (inCode(offset) || !originalUrlSet.has(url)) return full;
    // A link that was only the image still needs something to click.
    return text[offset - 1] === "[" && text.startsWith("](", offset + full.length) ? (/[<>\\`/:]|www\./i.test(alt) ? "" : alt.trim()) || "image" : "";
  });
  inCode = codeOf(textWithoutImages);
  textWithoutImages = replaceHtmlImages(textWithoutImages, (full, _before: string, src: string, _after: string, offset: number) =>
    (originalUrlSet.has(src) && !inCode(offset) ? "" : full));
  // Collapse the blank space the removed images left behind.
  textWithoutImages = textWithoutImages.replace(/\n{3,}/g, "\n\n").trim();

  // Sign clickable preview LINKS too (not just images) so a URL the agent posts
  // in a chat surface opens without a session cookie. Same host-scoped `_pvt`
  // token. Covers markdown links `[label](url)` and bare `http(s)://…` URLs.
  textWithUrls = signPreviewLinks(textWithUrls, hostMatcher, tokenFor);
  textWithoutImages = signPreviewLinks(textWithoutImages, hostMatcher, tokenFor);

  return {
    textWithUrls,
    textWithoutImages,
    images: Array.from(imagesByOriginal.values()),
  };
}

/**
 * Whether a URL, as written, is on the preview host. Not `new URL(…).host`: that
 * forgives what markdown and browsers read otherwise (`http://preview\@evil.example`
 * parses as the preview, and is a link to evil.example), and the token goes
 * wherever the written URL leads.
 */
function isPreviewUrl(url: string, hostMatcher: RegExp): boolean {
  const host = /^https?:\/\/([A-Za-z0-9.:-]+)(?:[/?#][^\s<>"`]*)?$/i.exec(url)?.[1];
  // `preview/a*//evil.example` can be read as two. A URL in a parameter is fine, unless its `_` may end an emphasis.
  if (/(?:[/\\]{2}|https?:|(?<=[*~(]|_=)www\.)/i.test(url.slice(8).replace(/([?&][\w.-]*[A-Za-z0-9.-]=)(?:https?:\/\/)?(?:www\.)?/gi, "$1"))) return false;
  return !!host && (hostMatcher.test(host) || hostMatcher.test(host.replace(/:(?:80|443)$/, "")));
}

/**
 * Where a text has, or may have, an HTML tag, as [start, end] offsets. A `>` in
 * a quoted attribute does not end one. Every `<name` counts, also in what looks
 * like another tag: which of the two is real depends on who reads it. One that
 * is not closed in its paragraph, or in the code it is shown in, is no tag.
 */
function htmlTags(text: string): [number, number][] {
  const tags: [number, number][] = [];
  const start = /<\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>])/g;
  let budget = 1_000_000;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    let quote = "";
    let last = "";
    let i = start.lastIndex;
    const inCode = text[m.index - 1] === "`";
    for (; i < text.length && budget > 0; i++, budget--) {
      const c = text[i];
      if ((c === "`" && inCode) || (c === "\n" && /^\n[ \t\r]*\n/.test(text.slice(i, i + 100)))) i = text.length;
      if (quote && quote !== " ") { if (c === quote) quote = ""; }
      else if (c === ">") break;
      else if (!c.trim()) quote = "";
      // What follows a `=` is a value: in quotes, or up to a space.
      else if (!quote && last === "=") quote = c === '"' || c === "'" ? c : " ";
      if (c.trim()) last = c;
    }
    if (budget <= 0) {
      // Not worth the time: take the rest for one.
      tags.push([m.index, text.length]);
      break;
    }
    if (i < text.length) tags.push([m.index, i]);
  }
  return tags;
}

const URL_START_RE = /[/\\]{2}|https?:|www\.|%2F/i;

/**
 * Tells whether an offset is inside an HTML tag, or inside a link or URL that
 * began earlier. A token added there would go to whatever site that one leads
 * to. `from` is where the last signed one ended.
 *
 * Only what is clearly so counts: a reply's own links must keep working. The
 * dashboard also checks where each link leads once it is parsed.
 */
function insideAnother(text: string): (offset: number, from?: number) => boolean {
  const tags = htmlTags(text);
  return (offset, from = 0) => {
    if (tags.some(([start, end]) => start < offset && offset <= end)) return true;
    const start = Math.max(from, text.lastIndexOf("\n", offset - 1) + 1, offset - 2000);
    let before = "";
    let at = start;
    // Tags that ended before are over, whatever is in them.
    for (const [open, close] of tags) {
      if (open >= offset) break;
      if (close < at) continue;
      before += text.slice(at, Math.max(at, open));
      at = close + 1;
    }
    before = (before + text.slice(at, offset))
      // An escaped bracket closes nothing.
      .replace(/\\[<>]/g, "\\\\");
    // A complete link is over, unless it is itself in a URL.
    let rest = "";
    let done = 0;
    for (const m of before.matchAll(/\[[^[\]]{0,200}\]\([^()\s<>]{1,2000}\)/g)) {
      const piece = before.slice(done, m.index);
      if (URL_START_RE.test((rest + piece).split(/\s/).pop()!)) break;
      rest = `${/<[^>]*$/.exec(rest + piece)?.[0] ?? ""} `;
      done = m.index + m[0].length;
    }
    before = rest + before.slice(done);
    // Right before, in one piece: a URL that goes on here (`https://evil/`, `//evil`, `http:evil`, `www.evil`).
    const line = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
    if (URL_START_RE.test(before.split(/^[ \t>]*\|/.test(line) ? /[\s|]/ : /\s/).pop()!)) return true;
    // Or one in angle brackets, which may have spaces in it.
    const angle = before.lastIndexOf("<");
    return angle > before.lastIndexOf(">") && /^<\s*(?:[/\\]{2}|https?:|www\.)/i.test(before.slice(angle));
  };
}

/**
 * Tells whether a link's or image's label has the start of a tag that ends past
 * it: `![<img src="https://evil/?x=](preview)">` is a picture from evil, with
 * the preview's address in its own.
 */
function cutByTag(text: string): (label: string, labelStart: number) => boolean {
  const tags = htmlTags(text);
  return (label, labelStart) => {
    const labelEnd = labelStart + label.length;
    return tags.some(([start, end]) => labelStart <= start && start < labelEnd && end >= labelEnd) || /<[A-Za-z][A-Za-z0-9+.-]*:[^<>\s]*$/.test(label);
  };
}

/** Escape what ends a URL, or splits it, for some of what reads the text (the dashboard, Slack). */
const escapeUrl = (url: string): string =>
  url.replace(/[()[\]*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Add the token to a URL as it was written. Going through URL.toString() would
 * also rewrite the rest (a trailing slash, escapes, case), and a reader of the
 * text could not get the original back by dropping the token.
 */
function withToken(url: string, token: string): string {
  const hashAt = url.indexOf("#");
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const [path, ...rest] = (hashAt === -1 ? url : url.slice(0, hashAt)).split("?");
  // Idempotent: replace an existing _pvt rather than add a second one.
  const params = rest.join("?").split("&").filter((p) => p && !new URLSearchParams(p).has("_pvt"));
  return `${path}?${[...params, `_pvt=${encodeURIComponent(token)}`].join("&")}${hash}`;
}

// What signPreviewLinks looks at, in one pass so that whichever starts first
// wins: a fenced block, inline code, a markdown link or image, a bare URL.
// A bare URL ends at the markdown around it (`**`, a backtick, a table's `|`),
// and is skipped after `](`, a quote, `=` or `]`: those belong to a link, an
// attribute or an assignment.
const LINK_OR_CODE_RE = new RegExp(
  [
    /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?<fence>`{3,}(?=[^`\n]*$)|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\k<fence>[`~]*[ \t\r]*$|(?![\s\S]))/.source,
    /(?<!`)(?<ticks>`+)(?!`)(?<code>(?:(?!\n[ \t\r]*\n)[\s\S])*?[^`])\k<ticks>(?!`)/.source,
    /(?<image>!?)\[(?<label>(?:!\[[^[\]\n]{0,1000}\]\([^)\s]{0,2000}\)|\\[[\]]|\[[^[\]\n]{0,200}\](?![([])|[^[\]\n]){1,1000})\]\((?<href><[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)(?<title>\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/.source,
    /(?<!\]\(|["'=\]A-Za-z0-9])(?<bare>https?:\/\/(?:[^\s<>()[\]`*|\\]|\*(?!\*)|\\\||\([^\s()<>`]*\)|\[[^\s[\]<>`]*\])+)/.source,
  ].join("|"),
  "gm",
);
/** Tells whether an offset is in a code block or inline code. */
function codeOf(text: string): (offset: number) => boolean {
  const code: [number, number][] = [];
  const next = new RegExp(LINK_OR_CODE_RE);
  for (let m = next.exec(text); m; m = next.exec(text)) {
    // An escaped backtick opens nothing: go on right after it.
    if (m.groups!.code !== undefined && /(?<!\\)(?:\\\\)*\\$/.test(text.slice(Math.max(0, m.index - 50), m.index))) next.lastIndex = m.index + 1;
    // One in a quote or list, or without its closing fence, may have ended sooner.
    else if (m.groups!.fence !== undefined ? /^[ \t]*[`~]/.test(m[0]) && /\n[ \t>]*(?:`{3,}|~{3,})[ \t]*$/.test(m[0]) : m.groups!.code !== undefined) code.push([m.index, m.index + m[0].length]);
  }
  return (offset) => code.some(([start, end]) => start <= offset && offset < end);
}

const URL_ONLY_RE = /^https?:\/\/[^\s<>()[\]{}`*|\\]+$/;

/** Which emphasis (`_`, `~~`) opened in a text is still open at its end, as the characters that would close it. */
function openEmphasis(before: string): string {
  // Without its code, and without what is already bold.
  const paragraph = before.slice(before.lastIndexOf("\n\n") + 1).replace(/`[^`]*`/g, "").replace(/__([^_\n]+)__/g, "$1");
  const count = (re: RegExp) => paragraph.match(re)?.length ?? 0;
  const italic = count(/(?<![A-Za-z0-9_?&/])_(?=\S|$)/g) > count(/(?<=[^\s_])_(?![A-Za-z0-9_])(?!$)/g);
  return (italic ? "_" : "") + (count(/~~/g) % 2 ? "~" : "");
}

/** The punctuation after a bare URL that is not part of it: a sentence's, and what closes an emphasis. */
function trailingPunctuation(url: string, before: string): string {
  return new RegExp(`[.,;:!?'"*${openEmphasis(before)}]+$`).exec(url)?.[0] ?? "";
}

/** Append the `_pvt` token to preview-host URLs in clickable links + bare URLs.
 *  Host-scoped so external URLs are never touched; idempotent (replaces _pvt).
 *  Code is left as written, except inline code that is only a preview URL: an
 *  agent means that as a link, so it becomes one. */
function signPreviewLinks(
  text: string,
  hostMatcher: RegExp,
  tokenFor: () => string,
): string {
  const sign = (rawUrl: string): string | null =>
    isPreviewUrl(rawUrl, hostMatcher) ? withToken(escapeUrl(rawUrl), tokenFor()) : null;

  const inside = insideAnother(text);
  const cut = cutByTag(text);
  let linkEnd = 0;
  return text.replace(LINK_OR_CODE_RE, (full: string, ...args: unknown[]) => {
    const { code, image, label, href, title = "", bare } = args[args.length - 1] as Record<string, string | undefined>;
    const [offset, input] = args.slice(-3) as [number, string];
    if (inside(offset, linkEnd)) return full;
    if (code !== undefined) {
      // The label of a reference link (``[`url`][1]``) is one already.
      if (input[offset - 1] === "[" && input[offset + full.length] === "]") return full;
      const url = code.trim();
      const signed = URL_ONLY_RE.test(url) ? sign(url) : null;
      if (signed) linkEnd = offset + full.length;
      return signed ? `[${url}](${signed})` : full;
    }
    // Images were signed before this.
    if (href !== undefined && !image) {
      if (cut(label ?? "", offset + 1)) return full;
      const angled = href.startsWith("<");
      const signed = sign(angled ? href.slice(1, -1).trim().replace(/ /g, "%20") : href);
      if (signed) linkEnd = offset + full.length;
      return signed ? `[${label}](${angled ? `<${signed}>` : signed}${title})` : full;
    }
    if (bare !== undefined) {
      // `\` followed by text escapes it: the URL goes on, past what was read here.
      if (/^\\[^\s|]/.test(input.slice(offset + bare.length, offset + bare.length + 2))) return full;
      const trail = trailingPunctuation(bare, input.slice(Math.max(0, offset - 2000), offset));
      const signed = sign(bare.slice(0, bare.length - trail.length));
      if (signed) linkEnd = offset + bare.length;
      return signed ? signed + trail : full;
    }
    return full;
  });
}
