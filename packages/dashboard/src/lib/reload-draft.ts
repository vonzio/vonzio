// Text typed for a new chat, kept across a reload of the page and nothing
// else: not after a visit to another site, where it may since have been sent.

/** One entry for all pages, `[path, text]`: loading any of them clears it. */
const KEY = "vonzio_reload_draft";

export interface ReloadDraft {
  /** What was typed on this page when it was reloaded. Reading it doesn't use it up. */
  read(): string;
  used(): void;
  /** For `pagehide`. */
  save(text: string, event: { persisted: boolean }): void;
}

export function createReloadDraft(win: Window): ReloadDraft {
  const path = win.location.pathname;
  let kept = "";
  try {
    const [nav] = win.performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    const saved = win.sessionStorage.getItem(KEY);
    win.sessionStorage.removeItem(KEY);
    const [from, text] = saved ? (JSON.parse(saved) as [string, string]) : [];
    if (nav?.type === "reload" && from === path && text) kept = text;
  } catch { /* no storage */ }
  return {
    read: () => (win.location.pathname === path ? kept : ""),
    used: () => { if (win.location.pathname === path) kept = ""; },
    save(text, { persisted }) {
      // Persisted: the browser may keep the page as it is, for the Back button.
      if (persisted || !text) return;
      try { win.sessionStorage.setItem(KEY, JSON.stringify([win.location.pathname, text])); } catch { /* full, or no storage */ }
    },
  };
}
