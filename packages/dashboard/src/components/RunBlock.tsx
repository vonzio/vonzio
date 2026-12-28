import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { MessageSquarePlus, Play, Square, SquareTerminal, X } from "lucide-react";
import { Confirm } from "../brand/components.js";
import { isLongRunning, isRisky, messageFor } from "../lib/run-command.js";
import { cancelRun, clearRun, getRun, startRun, stopRun, subscribeRuns, wantRunTab, type Run } from "../lib/run-terminal.js";

interface RunContextValue {
  workspaceId: string;
  /** Null until the chat has a workspace running. */
  containerId: string | null;
  request: (key: string, code: string, ownTab?: boolean, confirmed?: boolean) => void;
  addToMessage: (text: string) => void;
  openTerminal: (tabId: string) => void;
}

const RunContext = createContext<RunContextValue | null>(null);

/** Gives the shell blocks inside it a Run button. */
export function RunProvider({ workspaceId, containerId, addToMessage, showTerminal, children }: {
  workspaceId: string | null;
  containerId: string | null;
  addToMessage: (text: string) => void;
  showTerminal: () => void;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState<{ workspaceId: string; key: string; code: string; ownTab: boolean } | null>(null);
  const start = useCallback((run: { key: string; code: string; ownTab: boolean }) => {
    if (workspaceId && containerId) startRun({ ...run, workspaceId, containerId });
  }, [workspaceId, containerId]);
  // Asked in another chat: not to be run in this one.
  if (asking && asking.workspaceId !== workspaceId) setAsking(null);
  const value = useMemo<RunContextValue | null>(() => workspaceId ? {
    workspaceId,
    containerId,
    request: (key, code, ownTab = false, confirmed = false) => {
      const run = { key, code, ownTab };
      if (isRisky(code) && !confirmed) setAsking({ workspaceId, ...run }); else start(run);
    },
    addToMessage,
    openTerminal: (tabId) => { wantRunTab(workspaceId, tabId); showTerminal(); },
  } : null, [workspaceId, containerId, start, addToMessage, showTerminal]);

  return (
    <RunContext.Provider value={value}>
      {children}
      <Confirm
        open={!!asking}
        title="Run this command?"
        body={asking && (
          <>
            It can delete, overwrite or publish something, and can't be undone.
            <pre style={{ marginTop: 10, maxHeight: 200, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "var(--vz-font-mono)", fontSize: 12, background: "var(--vz-mute)", border: "1px solid var(--vz-border)", borderRadius: "var(--vz-radius-md)", padding: "8px 10px" }}>{asking.code}</pre>
          </>
        )}
        confirmLabel="Run"
        onConfirm={() => { if (asking) start(asking); setAsking(null); }}
        onCancel={() => setAsking(null)}
      />
    </RunContext.Provider>
  );
}

function useRun(key: string): Run | undefined {
  const workspaceId = useContext(RunContext)?.workspaceId;
  return useSyncExternalStore(subscribeRuns, () => workspaceId ? getRun(workspaceId, key) : undefined);
}

const label = { display: "inline-flex", alignItems: "center", gap: 4, height: 22, padding: "0 7px", width: "auto", fontSize: 11, letterSpacing: 0, color: "var(--vz-ink-2)" } as const;

/** In the header of a shell block: Run, or Stop while it runs. */
export function RunButtons({ runKey, code }: { runKey: string; code: string }) {
  const ctx = useContext(RunContext);
  const run = useRun(runKey);
  if (!ctx) return null;
  if (run?.state === "running") {
    return (
      <button type="button" className="vz-action-btn" style={label} onClick={() => stopRun(ctx.workspaceId, runKey)}
        title={run.stopping ? "It is still running: close its terminal" : "Stop (Ctrl-C)"}>
        <Square className="w-3 h-3" /> {run.stopping ? "Force stop" : "Stop"}
      </button>
    );
  }
  const off = !ctx.containerId;
  const hint = off ? "Send a message first: this chat's workspace is not running" : undefined;
  if (run?.state === "waiting") {
    return (
      <>
        <button type="button" className="vz-action-btn" style={label} disabled={off} title={hint} onClick={() => ctx.request(runKey, code, true, true)}>
          Run in a new tab
        </button>
        <button type="button" className="vz-action-btn" style={label} onClick={() => cancelRun(ctx.workspaceId, runKey)}>Cancel</button>
      </>
    );
  }
  return (
    <>
      {isLongRunning(code) && (
        <button type="button" className="vz-action-btn" style={label} disabled={off} onClick={() => ctx.request(runKey, code, true)}
          title={hint ?? "It keeps running: in its own tab, it doesn't hold up the next blocks"}>
          Run in a new tab
        </button>
      )}
      <button type="button" className="vz-action-btn" style={label} disabled={off} onClick={() => ctx.request(runKey, code)}
        title={hint ?? "Run it in this chat's workspace"}>
        <Play className="w-3 h-3" /> {run ? "Run again" : "Run"}
      </button>
    </>
  );
}

function statusOf(run: Run): { text: string; color: string } {
  if (run.state === "waiting") return { text: "Waiting for the terminal", color: "var(--vz-muted)" };
  if (run.state === "running") return { text: run.stopping ? "Stopping…" : "Running…", color: "var(--vz-sodium)" };
  if (run.problem) return { text: run.problem, color: "var(--vz-fail)" };
  if (run.stopped || run.exitCode === 130) return { text: "Stopped", color: "var(--vz-muted)" };
  if (run.exitCode) return { text: `Failed · code ${run.exitCode}`, color: "var(--vz-fail)" };
  return { text: "Done", color: "var(--vz-ok)" };
}

/** Under a shell block: how its run goes, and what it printed. */
export function RunOutput({ runKey }: { runKey: string }) {
  const ctx = useContext(RunContext);
  const run = useRun(runKey);
  // Follows the output, unless the user scrolled up.
  const follow = useCallback((el: HTMLPreElement | null) => {
    if (el && (el.dataset.held !== "true")) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.output]);
  if (!ctx || !run) return null;
  const { text, color } = statusOf(run);
  const done = run.state === "done";
  return (
    <div style={{ borderTop: "1px solid var(--vz-border)", background: "var(--vz-card)" }}>
      <div className="flex items-center gap-1 flex-wrap" style={{ padding: "4px 6px 4px 10px", fontFamily: "var(--vz-font-mono)", fontSize: 11, color: "var(--vz-muted)" }}>
        <span role="status" style={{ color }}>{text}</span>
        <span className="ml-auto flex items-center gap-1">
        {done && (run.output || run.exitCode !== null) && (
          <button type="button" className="vz-action-btn" style={label} title="Put the command and its output in your message"
            onClick={() => ctx.addToMessage(messageFor(run.code, run.output, run.exitCode))}>
            <MessageSquarePlus className="w-3 h-3" /> Add to message
          </button>
        )}
        <OpenTerminal run={run} open={ctx.openTerminal} />
        {done && (
          <button type="button" className="vz-action-btn" style={{ width: 22, height: 22 }} title="Remove the output" aria-label="Remove the output"
            onClick={() => clearRun(ctx.workspaceId, runKey)}>
            <X className="w-3 h-3" />
          </button>
        )}
        </span>
      </div>
      {(run.output || (done && !run.problem)) && (
        <pre
          ref={follow}
          onScroll={(e) => { const el = e.currentTarget; el.dataset.held = String(el.scrollHeight - el.scrollTop - el.clientHeight > 24); }}
          style={{ margin: 0, padding: "0 10px 8px", maxHeight: 320, overflow: "auto", whiteSpace: "pre", background: "transparent", border: 0, borderRadius: 0, fontFamily: "var(--vz-font-mono)", fontSize: 12, lineHeight: 1.5, color: run.output ? "var(--vz-ink-2)" : "var(--vz-muted-2)" }}
        >
          {run.output || "No output"}
        </pre>
      )}
    </div>
  );
}

function OpenTerminal({ run, open }: { run: Run; open: (tabId: string) => void }) {
  if (run.problem) return null;
  return (
    <button type="button" className="vz-action-btn" style={label} title="See it in the Console tab" onClick={() => open(run.tabId)}>
      <SquareTerminal className="w-3 h-3" /> Terminal
    </button>
  );
}
