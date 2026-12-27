/**
 * Drop the `_pvt` preview token from a link's visible text. The server signs
 * preview URLs in agent output so they open without a session cookie; the
 * token belongs in the href, not in the transcript.
 */
export function stripPreviewToken(text: string, token = /([?&])_pvt=[^&#\s]*(&?)/g): string {
  return text.replace(token, (_m, sep: string, amp: string) =>
    sep === "?" ? (amp ? "?" : "") : amp ? "&" : "");
}

/** Within a reply, the markdown after a URL (`)`, `**`, a full stop) is not part of the token. */
const TOKEN_IN_TEXT = /([?&])_pvt=(?:[\w.%-]*[A-Za-z0-9])?(&?)/g;

/**
 * Whether two texts are the same reply. Each time the server sends one it signs
 * the preview links again, with a new token, escapes some of their characters, and turns a preview URL written as
 * code into a link; neither makes it another reply.
 */
export function isSameReply(a: string, b: string): boolean {
  const plain = (s: string) =>
    stripPreviewToken(s, TOKEN_IN_TEXT)
      .replace(/%(?:28|29|2A|5B|5D)/g, decodeURIComponent)
      .replace(/(`+) *(https?:\/\/[^\s`]+) *\1/g, "$2")
      .replace(/\[(https?:\/\/\S+?)\]\(\1\)/g, "$1")
      .trim();
  return plain(a) === plain(b);
}

/** Whether a link leads to a preview, given the address previews have. */
function isPreview(href: string, template: string): boolean {
  try {
    const [url, wanted] = [href, template.replace("{container_id}", "x").replace("{port}", "1")]
      .map((u) => new URL(u, globalThis.location?.href));
    // Browsers skip these, and what is around them then reads as something else.
    if (/[\x00-\x1f]/.test(href)) return false;
    if (url.protocol !== wanted.protocol || url.username) return false;
    // `{container_id}-{port}.previews.example`: all but the first label is the same for every preview.
    // `example/preview/{container_id}/{port}/`: the host is, and how the path starts.
    const perHost = /^[^/]*:\/\/[^/]*\{/.test(template);
    const rest = (host: string) => (perHost ? host.slice(host.indexOf(".")) : host);
    const root = perHost ? "/" : wanted.pathname.split("/x/")[0] + "/";
    if (rest(url.host) !== rest(wanted.host) || !url.pathname.startsWith(root)) return false;
    // With another preview in it, or a path that is not the one it leads to (`..`), whose token it is cannot be told.
    const written = href.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).toLowerCase();
    const [, host, after] = /^(?:https?:\/\/([^/?#\\]*))?([\s\S]*)$/.exec(written)!;
    // Browsers read other spellings of a host as the same one. Nobody writes them for a good reason.
    if (host !== undefined && host.replace(/:(?:80|443)$/, "") !== url.host) return false;
    const others = perHost ? after.replaceAll(`//${url.host}`, "") : after;
    return !others.includes(rest(wanted.host)) && (perHost || href.replace(/^https?:\/\/[^/]*/i, "").split(/[?#]/)[0] === url.pathname);
  } catch {
    return false;
  }
}

/** Which emphasis (`_`, `~~`) opened in a text is still open at its end, as the characters that would close it. */
export function openEmphasis(before: string): string {
  // Without its code, and without what is already bold.
  const paragraph = before.slice(before.lastIndexOf("\n\n") + 1).replace(/`[^`]*`/g, "").replace(/__([^_\n]+)__/g, "$1");
  const count = (re: RegExp) => paragraph.match(re)?.length ?? 0;
  const italic = count(/(?<![A-Za-z0-9_?&/])_(?=\S|$)/g) > count(/(?<=[^\s_])_(?![A-Za-z0-9_])(?!$)/g);
  return (italic ? "_" : "") + (count(/~~/g) % 2 ? "~" : "");
}

interface HastNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

/**
 * Keeps the preview token on links and images of previews only, and out of the
 * text (a form would send what is in its fields). The server adds
 * it to a reply's text, where an address can be made to look like a preview's
 * and lead elsewhere; here it is known where each one leads.
 */
export function rehypePreviewToken() {
  const template = (globalThis as unknown as { __VONZIO_PREVIEW_URL_TEMPLATE?: string }).__VONZIO_PREVIEW_URL_TEMPLATE ?? "/";
  // Markdown may have read the `_` as the start of an emphasis.
  const drop = (text: string) => stripPreviewToken(text, TOKEN_IN_TEXT).replace(/_pvt=[^&#\s]*|pvt=[\w.%-]{20,}/g, "");
  // Text may be code about the parameter: there, only a real token goes (`container:user:time:signature`, see preview-auth.ts).
  const dropFromText = (text: string) =>
    stripPreviewToken(text, /([?&])_pvt=[\w.%:-]{1,400}(?:%3A|:)[0-9a-f]{64}(&?)/gi).replace(/_?pvt=[\w.%:-]{1,400}(?:%3A|:)[0-9a-f]{64}/gi, "");
  const visit = (node: HastNode) => {
    if (typeof node.value === "string") node.value = dropFromText(node.value);
    // These read or move the links around them.
    if (/^(?:style|base|link|meta)$/i.test(node.tagName ?? "")) Object.assign(node, { type: "text", value: "", tagName: undefined, properties: {}, children: [] });
    if (node.properties) delete node.properties.ping;
    for (const [name, value] of Object.entries(node.properties ?? {})) {
      const text = Array.isArray(value) ? value.join(" ") : value;
      if (typeof text !== "string" || !text.includes("pvt=")) continue;
      if (((node.tagName === "a" && name === "href") || (node.tagName === "img" && name === "src")) && isPreview(text, template)) continue;
      node.properties![name] = drop(text);
    }
    node.children?.forEach(visit);
  };
  return visit;
}
