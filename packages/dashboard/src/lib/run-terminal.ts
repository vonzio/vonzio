import type { IBuffer, IMarker } from "@xterm/xterm";
import { encodeForShell, forSharedShell, parseRunSignal } from "./run-command.js";
import { openShell, type Shell } from "./shell.js";
import { parseGet, type GetRequest } from "./terminal-get.js";

/**
 * The Run button on a chat's shell blocks. A chat has one Run terminal, which
 * its blocks share, one after the other. It lives here and not in the Terminal
 * tab, which shows it: a block runs too when that tab is closed, or on a phone,
 * where it would cover the chat.
 *
 * Kept until the page is reloaded.
 */

export interface Run {
  key: string;
  code: string;
  state: "waiting" | "running" | "done";
  output: string;
  /** Null when there is none: it was stopped with its shell, or never ran. */
  exitCode: number | null;
  /** Why it didn't end as it should. */
  problem?: string;
  stopped?: boolean;
  /** Stop was pressed: again, it closes the shell. */
  stopping?: boolean;
  tabId: string;
}

export interface RunTab {
  id: string;
  label: string;
  shell: Shell;
  /** Where the terminal is drawn. Moves with it from one Terminal tab to the next. */
  host: HTMLDivElement;
  /** A file the shell offers to send (`vz get`). */
  offer: GetRequest | null;
}

interface Tab extends RunTab {
  workspaceId: string;
  containerId: string;
  shared: boolean;
  /** At a prompt. */
  idle: boolean;
  /** Something was typed in it since its line was last cleared. */
  typed: boolean;
  queue: string[];
  /** `from`: where its line was typed, then where its output begins. */
  current: { key: string; from: IMarker | null; started: boolean } | null;
  watchdog?: ReturnType<typeof setTimeout>;
}

/** How long a shell may take to start, then to take a block. */
const START_MS = 30_000;
const ANSWER_MS = 10_000;
/** For a command typed ahead to begin, before the line is cleared. */
const TYPED_MS = 300;
const LIVE_LINES = 300;
const MAX_LINES = 5000;
const MAX_CHARS = 200_000;

const runs = new Map<string, Run>();
const tabs = new Map<string, Tab>();
let tabLists = new Map<string, RunTab[]>();
const wanted = new Map<string, string>();
const listeners = new Set<() => void>();
let seq = 0;

const emit = () => { for (const l of [...listeners]) l(); };
export const subscribeRuns = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

const runKey = (workspaceId: string, key: string) => `${workspaceId}\n${key}`;
export const getRun = (workspaceId: string, key: string): Run | undefined => runs.get(runKey(workspaceId, key));

const NO_TABS: RunTab[] = [];
export const getRunTabs = (workspaceId: string): RunTab[] => tabLists.get(workspaceId) ?? NO_TABS;

/** The run tab to show next, once. */
export const wantRunTab = (workspaceId: string, tabId: string) => { wanted.set(workspaceId, tabId); emit(); };
export const wantedRunTab = (workspaceId: string) => wanted.get(workspaceId);
export const clearWantedRunTab = (workspaceId: string) => { wanted.delete(workspaceId); };

function tabsChanged() {
  tabLists = new Map();
  for (const t of tabs.values()) tabLists.set(t.workspaceId, [...(tabLists.get(t.workspaceId) ?? []), { ...t }]);
  emit();
}

function update(workspaceId: string, key: string, change: Partial<Run>) {
  const id = runKey(workspaceId, key);
  const run = runs.get(id);
  if (run) { runs.set(id, { ...run, ...change }); emit(); }
}

/** What a run printed, as the terminal shows it: a progress bar is its last state. */
export function readOutput(buffer: IBuffer, from: number, maxLines: number): string {
  const to = buffer.baseY + buffer.cursorY;
  // `clear` puts the cursor above where the run began.
  let y = from > to ? buffer.baseY : from;
  const cut = to - y + 1 > maxLines;
  if (cut) y = to - maxLines + 1;
  const lines: string[] = [];
  for (; y <= to; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    // A long line fills the width, and goes on in the next.
    const wraps = buffer.getLine(y + 1)?.isWrapped ?? false;
    const text = line.translateToString(!wraps);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  const text = lines.join("\n").trimEnd();
  return (cut || text.length > MAX_CHARS ? "…\n" : "") + text.slice(-MAX_CHARS);
}

function outputOf(tab: Tab, maxLines: number): string {
  const { from } = tab.current!;
  // Scrolled out of what the terminal keeps.
  const line = !from || from.isDisposed ? 0 : from.line;
  return readOutput(tab.shell.term.buffer.normal, line, maxLines);
}

function finish(tab: Tab, change: Partial<Run>) {
  const { current } = tab;
  if (!current) return;
  clearTimeout(tab.watchdog);
  const output = current.started ? outputOf(tab, MAX_LINES) : "";
  const stopped = getRun(tab.workspaceId, current.key)?.stopping;
  current.from?.dispose();
  tab.current = null;
  update(tab.workspaceId, current.key, { state: "done", stopping: false, stopped, output, exitCode: null, ...change });
}

function next(tab: Tab) {
  if (tab.current || !tab.idle || !tab.queue.length) return;
  if (tab.typed) { clearLine(tab); return; }
  const key = tab.queue.shift();
  if (key === undefined) return;
  tab.current = { key, from: tab.shell.term.registerMarker(0) ?? null, started: false };
  tab.idle = false;
  update(tab.workspaceId, key, { state: "running" });
  clearTimeout(tab.watchdog);
  tab.watchdog = setTimeout(() => close(tab, "The terminal did not answer. Try again."), ANSWER_MS);
  tab.shell.send(`eval "$(_vz_run)"$'\\n'\r`);
}

/**
 * Ctrl-C at the prompt, then the next block: what the user left there, which
 * can be the first lines of a command, would run with it.
 */
function clearLine(tab: Tab) {
  clearTimeout(tab.watchdog);
  tab.watchdog = setTimeout(() => {
    if (tab.current || !tab.idle) return;
    tab.typed = false;
    tab.idle = false;
    tab.watchdog = setTimeout(() => close(tab, "The terminal did not answer. Try again."), ANSWER_MS);
    tab.shell.send("\x03");
  }, TYPED_MS);
}

function onOsc(tab: Tab, data: string) {
  const offer = parseGet(data);
  if (offer) {
    // One at a time; others are dropped.
    if (!tab.offer) { tab.offer = offer; tabsChanged(); }
    return;
  }
  const signal = parseRunSignal(data);
  if (!signal) return;
  if (signal.type === "ready") {
    // A prompt before the block was taken is the one that was there.
    if (tab.current?.started) finish(tab, { exitCode: signal.code });
    if (tab.current) return;
    clearTimeout(tab.watchdog);
    tab.idle = true;
    next(tab);
  } else if (signal.type === "busy") {
    tab.idle = false;
  } else if (tab.current && !tab.current.started) {
    if (signal.type === "ask") {
      const run = runs.get(runKey(tab.workspaceId, tab.current.key));
      const { buffer } = tab.shell.term;
      const { from } = tab.current;
      // In a narrow terminal the line typed takes more than one row.
      const rows = from && !from.isDisposed ? buffer.normal.baseY + buffer.normal.cursorY - from.line : 1;
      if (run) tab.shell.send(encodeForShell(forSharedShell(run.code), Math.max(1, rows)));
    } else {
      clearTimeout(tab.watchdog);
      tab.current.started = true;
      tab.current.from?.dispose();
      tab.current.from = tab.shell.term.registerMarker(0) ?? null;
    }
  }
}

/** Close a tab. Its run, and those waiting for it, end with `problem`. */
function close(tab: Tab, problem: string) {
  if (tabs.get(tab.id) !== tab) return;
  tabs.delete(tab.id);
  clearTimeout(tab.watchdog);
  finish(tab, { problem });
  for (const key of tab.queue.splice(0)) update(tab.workspaceId, key, { state: "done", problem });
  tab.shell.dispose();
  tab.host.remove();
  tabsChanged();
}

function openTab(workspaceId: string, containerId: string, shared: boolean): Tab {
  const id = `run-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
  const others = [...tabs.values()].filter((t) => t.workspaceId === workspaceId && !t.shared).length;
  const host = document.createElement("div");
  host.style.cssText = "width:100%;height:100%";
  const tab: Tab = {
    id, workspaceId, containerId, shared, host,
    label: shared ? "Run" : `Run ${others + 2}`,
    idle: false, typed: false, queue: [], current: null, offer: null,
    shell: openShell({
      workspaceId,
      terminalId: id,
      run: true,
      onOsc: (data) => onOsc(tab, data),
      onExit: () => close(tab, "The shell was closed."),
      onClose: (reason) => close(tab, reason),
    }),
  };
  tab.shell.term.onData(() => { tab.typed = true; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  tab.shell.term.onWriteParsed(() => {
    if (!tab.current?.started || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (tabs.get(id) !== tab || !tab.current?.started) return;
      const { key } = tab.current;
      const output = outputOf(tab, LIVE_LINES);
      if (runs.get(runKey(workspaceId, key))?.output !== output) update(workspaceId, key, { output });
    }, 200);
  });
  tab.watchdog = setTimeout(() => close(tab, "The terminal did not start. Try again."), START_MS);
  tabs.set(id, tab);
  tabsChanged();
  return tab;
}

const activeRun = (workspaceId: string, key: string) => {
  const run = getRun(workspaceId, key);
  return run && run.state !== "done" ? run : null;
};

/** Run a block, after those already waiting. `ownTab`: in a terminal of its own, at once. */
export function startRun({ workspaceId, containerId, key, code, ownTab = false }: {
  workspaceId: string; containerId: string; key: string; code: string; ownTab?: boolean;
}) {
  const active = activeRun(workspaceId, key);
  if (active?.state === "running" || (active && !ownTab)) return;
  if (active) cancelRun(workspaceId, key);
  // A new container has none of the old one's shells.
  for (const t of [...tabs.values()]) {
    if (t.workspaceId === workspaceId && t.containerId !== containerId) close(t, "The workspace was restarted.");
  }
  // The tab this block had for itself, unless the user took it over.
  const old = tabs.get(getRun(workspaceId, key)?.tabId ?? "");
  if (ownTab && old && !old.shared && old.idle && !old.typed) close(old, "");
  const tab = (!ownTab && [...tabs.values()].find((t) => t.workspaceId === workspaceId && t.shared))
    || openTab(workspaceId, containerId, !ownTab);
  runs.set(runKey(workspaceId, key), { key, code, state: "waiting", output: "", exitCode: null, tabId: tab.id });
  tab.queue.push(key);
  emit();
  next(tab);
}

/** Take a waiting run out of the queue. */
export function cancelRun(workspaceId: string, key: string) {
  const run = getRun(workspaceId, key);
  if (run?.state !== "waiting") return;
  const tab = tabs.get(run.tabId);
  if (tab) tab.queue = tab.queue.filter((k) => k !== key);
  runs.delete(runKey(workspaceId, key));
  emit();
}

/** Ctrl-C. Pressed again, for a command that ignores it, close its terminal. */
export function stopRun(workspaceId: string, key: string) {
  const run = getRun(workspaceId, key);
  const tab = run && tabs.get(run.tabId);
  if (!tab || run.state !== "running") return;
  if (run.stopping) { close(tab, "Stopped, and its terminal closed."); return; }
  tab.shell.send("\x03");
  update(workspaceId, key, { stopping: true });
}

/** Remove a finished run's output from the chat. */
export function clearRun(workspaceId: string, key: string) {
  if (getRun(workspaceId, key)?.state === "done") { runs.delete(runKey(workspaceId, key)); emit(); }
}

export function closeRunTab(tabId: string) {
  const tab = tabs.get(tabId);
  if (tab) close(tab, "Its terminal was closed.");
}

export function dropOffer(tabId: string) {
  const tab = tabs.get(tabId);
  if (tab) { tab.offer = null; tabsChanged(); }
}
