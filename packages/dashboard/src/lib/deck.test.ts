import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DECK_CLOSED, opensForPreview, pageUrlIn, readDeck, saveDeck } from "./deck.js";

const store = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => { store.clear(); vi.unstubAllGlobals(); });

describe("readDeck", () => {
  it("is closed for a new chat, and for one saved when it always opened", () => {
    store.set("vonzio_panel_s1", JSON.stringify({ open: true, tab: "files" }));
    expect(readDeck("s1")).toEqual(DECK_CLOSED);
    expect(store.has("vonzio_panel_s1")).toBe(false);
    expect(readDeck(null)).toEqual(DECK_CLOSED);
  });

  it("gives back what was saved, and survives broken data", () => {
    const state = { open: true, tab: "files" as const, previewUrl: "http://x", width: 520, dismissed: false };
    saveDeck("s1", state);
    expect(readDeck("s1")).toEqual(state);
    store.set("vonzio_deck_s1", "{");
    expect(readDeck("s1")).toEqual(DECK_CLOSED);
  });
});

describe("opensForPreview", () => {
  const base = { live: true, narrow: false, dismissed: false, port: "3000", openedFor: new Set<string>() };
  it("opens for a new server", () => {
    expect(opensForPreview(base)).toBe(true);
    expect(opensForPreview({ ...base, openedFor: new Set(["5173"]) })).toBe(true);
  });
  it("stays as it is for a past event, a phone, a server already shown, or a user who closed it", () => {
    expect(opensForPreview({ ...base, live: false })).toBe(false);
    expect(opensForPreview({ ...base, narrow: true })).toBe(false);
    expect(opensForPreview({ ...base, dismissed: true })).toBe(false);
    expect(opensForPreview({ ...base, openedFor: new Set(["3000"]) })).toBe(false);
  });
});

describe("pageUrlIn", () => {
  const address = /https?:\/\/[\w-]+-(\d{4,5})\.vonzio\.localhost[^\s)"'*<>\]`]*/;
  const at = (path: string) => `http://brave-3000.vonzio.localhost${path}`;
  it("finds apps, folders and HTML", () => {
    for (const path of ["", "/", "/docs/start", "/a.b/", "/index.html", "/?q=a.png"]) {
      expect(pageUrlIn(`Running at ${at(path)}`, address)).toBe(at(path));
    }
  });
  it("skips files, and the full stop after an address", () => {
    expect(pageUrlIn(`![chart](${at("/chart.png")}) and ${at("/run.py")}`, address)).toBeNull();
    expect(pageUrlIn(`${at("/chart.png")}, then ${at("/app")}.`, address)).toBe(at("/app"));
  });
});
