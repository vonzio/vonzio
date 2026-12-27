import { useEffect, useRef } from "react";
import { createReloadDraft } from "@/lib/reload-draft.js";

const draft = createReloadDraft(window);

export const readReloadDraft = () => draft.read();

/** Keeps text that belongs to no chat yet across a reload of the page. Pass "" when there is none. */
export function useReloadDraft(text: string): void {
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => {
    draft.used();
    const save = (e: PageTransitionEvent) => draft.save(latest.current, e);
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);
}
