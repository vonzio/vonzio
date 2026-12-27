import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTED_EVENT, watchForUpdate } from "./update-check.js";

function setup(loaded: string | undefined) {
  const document = Object.assign(new EventTarget(), { hidden: false });
  const win = Object.assign(new EventTarget(), { document });
  const server: { version: string | undefined; down: boolean } = { version: "1.0.0", down: false };
  const fetchVersion = vi.fn(async () => {
    if (server.down) throw new Error("502");
    return server.version;
  });
  const onUpdate = vi.fn();
  const stop = watchForUpdate({ loaded, fetchVersion, onUpdate, win: win as unknown as Window });
  const fire = async (target: EventTarget, name: string) => {
    target.dispatchEvent(new Event(name));
    await vi.advanceTimersByTimeAsync(0);
  };
  return { document, win, server, fetchVersion, onUpdate, stop, fire };
}

describe("watchForUpdate", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("says so once, when the page reconnects to another version", async () => {
    const t = setup("1.0.0");
    await t.fire(t.win, CONNECTED_EVENT);
    expect(t.onUpdate).not.toHaveBeenCalled();
    t.server.version = "1.1.0";
    await t.fire(t.win, CONNECTED_EVENT);
    await t.fire(t.win, CONNECTED_EVENT);
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
  });

  it("ignores a server that is restarting", async () => {
    const t = setup("1.0.0");
    t.server.down = true;
    await t.fire(t.win, CONNECTED_EVENT);
    t.server.down = false;
    t.server.version = undefined;
    await t.fire(t.win, "online");
    expect(t.onUpdate).not.toHaveBeenCalled();
  });

  it("checks a hidden tab only once it is looked at", async () => {
    const t = setup("1.0.0");
    t.server.version = "1.1.0";
    t.document.hidden = true;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(t.fetchVersion).not.toHaveBeenCalled();
    t.document.hidden = false;
    await t.fire(t.document, "visibilitychange");
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
  });

  it("notices without a chat open, and stops when told to", async () => {
    const t = setup(undefined);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.onUpdate).not.toHaveBeenCalled();
    t.server.version = "1.1.0";
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.onUpdate).toHaveBeenCalledTimes(1);

    const stopped = setup("1.0.0");
    stopped.stop();
    await stopped.fire(stopped.win, CONNECTED_EVENT);
    expect(stopped.fetchVersion).not.toHaveBeenCalled();
  });
});
