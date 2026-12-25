import { useState } from "react";
import { ChevronDown, ChevronRight, ListChecks, Loader2 } from "lucide-react";
import { ToolBlock, ToolPill } from "./ChatCore.js";
import { describeCalls, describeRunning, elapsed, type ToolCall } from "../lib/tool-groups.js";

/** A run of tool calls as one line that unfolds. `live`: the agent is on it now. */
export function ToolGroup({ calls, live, containerId }: { calls: ToolCall[]; live: boolean; containerId: string | null }) {
  const [open, setOpen] = useState(false);
  const running = live && calls.some((c) => c.output === undefined);
  const failed = calls.filter((c) => c.failed);
  const settled = calls.every((c) => c.output !== undefined);
  const time = running ? null : elapsed(calls);
  const Chevron = open ? ChevronDown : ChevronRight;
  // Folded, a failed call still shows.
  const shown = open ? calls : failed;

  if (calls.length === 1) {
    const [c] = calls;
    return <ToolBlock tool={c.tool} input={c.input} output={c.output} pending={running} failed={c.failed} containerId={containerId} />;
  }

  return (
    <div
      className="my-1.5"
      style={{ background: "var(--vz-card)", border: "1px solid var(--vz-border)", borderRadius: "var(--vz-radius-md)", overflow: "hidden" }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="vz-tool-row w-full flex items-center gap-2.5"
        style={{ padding: "8px 12px", border: 0, cursor: "pointer", textAlign: "left" }}
      >
        <Chevron className="w-3 h-3 shrink-0" style={{ color: "var(--vz-muted-2)" }} />
        {running
          ? <Loader2 size={14} className="shrink-0 animate-spin" style={{ color: "var(--vz-sodium)" }} />
          : <ListChecks size={14} className="shrink-0" />}
        <span className={running ? "truncate" : undefined} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.4, color: "var(--vz-ink-2)" }}>
          {running ? `${describeRunning(calls)}…` : describeCalls(calls)}
        </span>
        <span className="shrink-0" style={{ fontFamily: "var(--vz-font-mono)", fontSize: 11, color: "var(--vz-muted-2)" }}>
          {running ? `${calls.filter((c) => c.output !== undefined).length}/${calls.length}` : time}
        </span>
        {failed.length > 0
          ? <ToolPill status="failed">{failed.length} failed</ToolPill>
          : !running && settled && <ToolPill status="ok">OK</ToolPill>}
      </button>
      {shown.map((c) => (
        <div key={c.key} style={{ borderTop: "1px solid var(--vz-border)", paddingLeft: 12 }}>
          <ToolBlock tool={c.tool} input={c.input} output={c.output} pending={live && c.output === undefined} failed={c.failed} containerId={containerId} nested />
        </div>
      ))}
    </div>
  );
}
