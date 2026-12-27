// Text typed for a new chat, kept across a reload of the page and nothing
// else: not after a visit to another site, where it may since have been sent.

const PREFIX = "vonzio_reload_draft:";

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
    if (nav?.type === "reload") kept = win.sessionStorage.getItem(PREFIX + path) ?? "";
    win.sessionStorage.removeItem(PREFIX + path);
  } catch { /* no storage */ }
  return {
    read: () => (win.location.pathname === path ? kept : ""),
    used: () => { if (win.location.pathname === path) kept = ""; },
    save(text, { persisted }) {
      // Persisted: the browser may keep the page as it is, for the Back button.
      if (persisted || !text) return;
      try { win.sessionStorage.setItem(PREFIX + win.location.pathname, text); } catch { /* full, or no storage */ }
    },
  };
}
