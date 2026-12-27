import { describe, expect, it } from "vitest";
import { createReloadDraft } from "./reload-draft.js";

function browser() {
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const load = (pathname: string, type: "navigate" | "reload" | "back_forward") => {
    const win = { location: { pathname }, sessionStorage, performance: { getEntriesByType: () => [{ type }] } };
    return { win, draft: createReloadDraft(win as unknown as Window) };
  };
  return { store, load };
}

describe("reload draft", () => {
  it("comes back once after a reload, on the same page", () => {
    const { load } = browser();
    load("/", "navigate").draft.save("half-typed", { persisted: false });
    const { win, draft } = load("/", "reload");
    win.location.pathname = "/w";
    expect(draft.read()).toBe("");
    win.location.pathname = "/";
    expect(draft.read()).toBe("half-typed");
    expect(draft.read()).toBe("half-typed");
    draft.used();
    expect(draft.read()).toBe("");
    expect(load("/", "reload").draft.read()).toBe("");
  });

  it("doesn't come back after a visit to another site", () => {
    const { load, store } = browser();
    load("/w", "navigate").draft.save("old", { persisted: false });
    // Back on another page of vonzio, then over to that one, and a reload there.
    const { win, draft } = load("/settings", "navigate");
    expect(store.size).toBe(0);
    win.location.pathname = "/w";
    draft.save("", { persisted: false });
    expect(load("/w", "reload").draft.read()).toBe("");
  });

  it("isn't saved when the page is kept for the Back button, or is empty", () => {
    const { load, store } = browser();
    const { draft } = load("/", "navigate");
    draft.save("sent later", { persisted: true });
    draft.save("", { persisted: false });
    expect(store.size).toBe(0);
  });
});
