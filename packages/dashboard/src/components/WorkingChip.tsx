import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { duration } from "../lib/tool-groups.js";

/** What the agent is doing, and for how long the user has been waiting. */
export function WorkingChip({ label, since }: { label: string; since?: Date }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = since ? Math.floor((now - since.getTime()) / 1000) : 0;

  return (
    <div className="flex pt-1">
      <div
        className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs min-w-0"
        style={{
          background: "var(--vz-card)",
          border: "1px solid var(--vz-border)",
          color: "var(--vz-muted)",
          boxShadow: "var(--vz-shadow-sm)",
        }}
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: "var(--vz-sodium)" }} />
        <span className="truncate">{label}</span>
        {seconds >= 1 && (
          <span aria-hidden="true" className="shrink-0" style={{ fontFamily: "var(--vz-font-mono)", fontSize: 11, color: "var(--vz-muted-2)", fontVariantNumeric: "tabular-nums" }}>
            {duration(seconds)}
          </span>
        )}
      </div>
    </div>
  );
}
