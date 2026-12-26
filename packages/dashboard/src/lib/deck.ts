import type { TabId } from "../components/RightPanel.js";

/** What a chat remembers about its Deck (the panel on the right). */
export interface DeckState {
  open: boolean;
  tab: TabId;
  previewUrl: string | null;
  width?: number;
  /** The user closed it in this chat: it no longer opens by itself. */
  dismissed: boolean;
}

export const DECK_CLOSED: DeckState = { open: false, tab: "preview", previewUrl: null, dismissed: false };

const key = (sessionId: string) => `vonzio_deck_${sessionId}`;

export function readDeck(sessionId: string | null | undefined): DeckState {
  if (!sessionId) return DECK_CLOSED;
  try {
    // Saved when the Deck opened on every chat, so it says nothing about what
    // the user wants.
    localStorage.removeItem(`vonzio_panel_${sessionId}`);
    return { ...DECK_CLOSED, ...JSON.parse(localStorage.getItem(key(sessionId)) ?? "{}") };
  } catch {
    return DECK_CLOSED;
  }
}

export function saveDeck(sessionId: string, state: DeckState): void {
  try { localStorage.setItem(key(sessionId), JSON.stringify(state)); } catch { /* quota/unavailable */ }
}

/**
 * Whether the Deck opens by itself for a preview address the agent just gave.
 * Once per server, and never over the user's choice.
 */
export function opensForPreview(o: {
  /** False for a past event, shown again when a chat is opened. */
  live: boolean;
  /** On a narrow screen the Deck covers the chat. */
  narrow: boolean;
  dismissed: boolean;
  /** The port, or null when the address has none. */
  port: string | null;
  openedFor: ReadonlySet<string>;
}): boolean {
  return o.live && !o.narrow && !o.dismissed && !o.openedFor.has(o.port ?? "");
}

/**
 * The first address in a text that shows a page: a route, a folder or HTML. A
 * script, a picture or an archive is a file the agent mentions, not an app.
 */
export function pageUrlIn(text: string, address: RegExp): string | null {
  for (const [found] of text.matchAll(new RegExp(address.source, "g"))) {
    const url = found.replace(/[.,;:!?]+$/, "");
    const last = url.replace(/^[^/]*\/\/[^/?#]*/, "").split(/[?#]/)[0].split("/").pop() ?? "";
    const dot = last.lastIndexOf(".");
    if (dot <= 0 || /^\.html?$/i.test(last.slice(dot))) return url;
  }
  return null;
}
