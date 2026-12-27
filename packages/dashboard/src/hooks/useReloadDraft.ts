import { useEffect, useRef } from "react";

const key = () => `vonzio_reload_draft:${window.location.pathname}`;

/** What was typed here when the page was reloaded. */
export function readReloadDraft(): string {
  try { return sessionStorage.getItem(key()) ?? ""; } catch { return ""; }
}

/** Keeps text that belongs to no chat yet across a reload of the page, and only that. Pass "" when there is none. */
export function useReloadDraft(text: string): void {
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => {
    try { sessionStorage.removeItem(key()); } catch { /* no storage */ }
    const save = () => {
      if (!latest.current) return;
      try { sessionStorage.setItem(key(), latest.current); } catch { /* full, or no storage */ }
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);
}
