// Tells an open page that the server was updated since it loaded: the page
// keeps running its old code until it is reloaded.

/** Sent on `window` each time the chat's socket connects: an update restarts the server. */
export const CONNECTED_EVENT = "vonzio:connected";

const CHECK_EVERY_MS = 5 * 60_000;

/**
 * Calls `onUpdate` once, when `fetchVersion` answers another version than
 * `loaded` (or than its own first answer, while that isn't known). Returns stop.
 */
export function watchForUpdate(opts: {
  loaded: () => string | undefined;
  fetchVersion: () => Promise<string | undefined>;
  onUpdate: () => void;
  win?: Window;
}): () => void {
  const win = opts.win ?? window;
  const doc = win.document;
  /** The first answer, for while the page's own version isn't known. */
  let first: string | undefined;
  let stopped = false;

  const check = async () => {
    if (stopped || doc.hidden) return;
    // While the server restarts it answers nothing, or a proxy's error page.
    const version = await opts.fetchVersion().catch(() => undefined);
    if (stopped || !version) return;
    first ??= version;
    if (version === (opts.loaded() ?? first)) return;
    stop();
    opts.onUpdate();
  };

  const timer = setInterval(check, CHECK_EVERY_MS);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", check);
    win.removeEventListener("online", check);
    win.removeEventListener(CONNECTED_EVENT, check);
  };
  doc.addEventListener("visibilitychange", check);
  win.addEventListener("online", check);
  win.addEventListener(CONNECTED_EVENT, check);
  if (!opts.loaded()) void check();
  return stop;
}
