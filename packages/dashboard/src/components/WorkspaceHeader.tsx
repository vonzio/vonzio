import { useRef, useState } from "react";
import { Pencil, PanelRightOpen, PanelRightClose, PanelLeftOpen, Plus, Download, EllipsisVertical, Menu, Shield, Copy, Check, RotateCw, WifiOff, Wrench, SquareTerminal } from "lucide-react";
import { Confirm, Pill } from "@/brand/components.js";
import { restartWorkspace } from "@/api/client.js";
import { getWorkspaceHeaderSlots } from "@/registry/index.js";
import { useEntitlements } from "@vonzio/dashboard-registry";
import type { ChatMessage } from "./ChatCore.js";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "./ui/dropdown-menu.js";

interface Props {
  name: string | null;
  sessionId?: string;
  status: string;
  connected: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenTerminal: () => void;
  toolsHidden: boolean;
  onToggleTools: () => void;
  onToggleSidebar?: () => void;
  /** True when the desktop workspace-list rail is collapsed — surfaces the
   *  expand + New task controls at the front of the header. */
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  onNewTask?: () => void;
  onRename: (name: string) => void;
  messages: ChatMessage[];
  workspaceName: string;
  profileName?: string;
  /** VPN tunnel routing this workspace's agent, if any. SaaS-only:
   *  OSS workspaces always pass undefined and no pill renders. */
  attachedTunnel?: { id: string; name: string } | null;
  /** Passed through to registry-injected header slots (e.g. the
   *  cp-dashboard VPN tunnel picker). */
  profileIdForSlot?: string;
}

// Map workspace status → status-pip color (left of the workspace name).
function pipColor(status: string, connected: boolean): string {
  if (!connected) return "var(--vz-fail)";
  switch (status) {
    case "active": case "running": return "var(--vz-sodium)";
    case "idle": return "var(--vz-info)";
    case "paused": case "resumable": return "var(--vz-warn)";
    case "completed": return "var(--vz-ok)";
    case "failed": return "var(--vz-fail)";
    default: return "var(--vz-muted-2)";
  }
}

function buildMarkdown(messages: ChatMessage[], workspaceName: string): string {
  let md = `# ${workspaceName}\n\n---\n`;
  for (const msg of messages) {
    if (msg.role === "user") {
      md += `\n**User:** ${msg.content}\n`;
    } else if (msg.role === "assistant") {
      md += `\n**Assistant:** ${msg.content}\n`;
    } else if (msg.role === "tool_result") {
      const truncated = msg.content.length > 500 ? msg.content.slice(0, 500) + "..." : msg.content;
      md += `\n> Tool: ${msg.tool ?? "unknown"}\n> ${truncated.replace(/\n/g, "\n> ")}\n`;
    }
  }
  return md;
}

function exportAsMarkdown(messages: ChatMessage[], workspaceName: string) {
  const md = buildMarkdown(messages, workspaceName);
  const blob = new Blob([md], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${workspaceName}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
}

export function WorkspaceHeader({
  name, sessionId, status, connected,
  panelOpen, onTogglePanel, onOpenTerminal, toolsHidden, onToggleTools, onToggleSidebar, onRename,
  messages, workspaceName, profileName,
  attachedTunnel, profileIdForSlot,
  sidebarCollapsed, onExpandSidebar, onNewTask,
}: Props) {
  const entitlements = useEntitlements();
  const headerSlots = getWorkspaceHeaderSlots().filter(
    (s) => !s.entitlement || entitlements.includes(s.entitlement),
  );
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(name ?? "");
  const [convoCopied, setConvoCopied] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const toTerminal = useRef(false);

  // The "Open in Telegram" deep-link button moved to
  // @vonzio/plugin-telegram/dashboard/WorkspaceHeaderTelegramButton.tsx
  // in Phase 3D.1e -- rendered via the registerWorkspaceHeaderSlot
  // contribution alongside other header slots below.

  function handleSubmit() {
    if (editValue.trim()) {
      onRename(editValue.trim());
    }
    setEditing(false);
  }

  async function restart() {
    if (!sessionId) return;
    setConfirmRestart(false);
    setRestarting(true);
    try {
      await restartWorkspace(sessionId);
    } catch { /* surfaced as a failed next-message if it didn't take */ }
    setTimeout(() => setRestarting(false), 1500);
  }

  async function copyConversation() {
    try {
      await navigator.clipboard.writeText(buildMarkdown(messages, workspaceName));
      setConvoCopied(true);
      setTimeout(() => setConvoCopied(false), 1500);
    } catch { /* clipboard unavailable (http origin) — no-op */ }
  }

  const statusLabel = connected ? status : "disconnected";

  // Running session token/cost total (sum of per-turn usage on assistant
  // messages). Dollars only count metered turns: a flat-rate provider's cost
  // is a notional estimate, not money spent.
  const sessionUsage = messages.reduce(
    (a, m) => m.usage
      ? {
          in: a.in + m.usage.input_tokens,
          out: a.out + m.usage.output_tokens,
          cost: a.cost + (m.usage.billing === "flat" ? 0 : m.usage.cost_usd),
        }
      : a,
    { in: 0, out: 0, cost: 0 },
  );

  return (
    <>
    <div
      className="vz-wsh flex items-center justify-between gap-2"
      style={{
        padding: "0 14px",
        height: 44,
        flexShrink: 0,
        borderBottom: "1px solid var(--vz-border)",
        background: "var(--vz-page)",
        // Container query context: collapse the header by the ACTUAL pane width
        // (not the viewport) so it degrades cleanly when the Deck/Preview panel
        // splits the screen — viewport breakpoints can't see the narrow pane.
        containerType: "inline-size",
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {/* Rail collapsed (desktop) — expand + New task move into the header */}
        {sidebarCollapsed && (
          <>
            <button
              type="button"
              onClick={onExpandSidebar}
              className="vz-action-btn"
              style={{ marginLeft: -4 }}
              title="Show chat list"
              aria-label="Show chat list"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onNewTask}
              className="vz-new-task vz-new-task--bar"
              title={`New chat (${MOD}K)`}
              aria-label="New chat"
            >
              <span className="vz-new-task__plus"><Plus className="w-3 h-3" strokeWidth={2.5} /></span>
              <span className="vz-wsh-label">New chat</span>
              <span className="vz-kbd vz-new-task__kbd">{MOD}K</span>
            </button>
          </>
        )}

        {/* Sidebar toggle — mobile only */}
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            className="lg:hidden vz-action-btn"
            style={{ marginLeft: -4 }}
          >
            <Menu className="w-4 h-4" />
          </button>
        )}

        {/* Status pip */}
        <span
          aria-hidden="true"
          style={{
            width: 8, height: 8, borderRadius: "50%",
            background: pipColor(status, connected),
            flexShrink: 0,
            ...(status === "active" && connected ? { animation: "vz-pulse 1.6s ease-in-out infinite" } : {}),
          }}
          title={statusLabel}
        />

        {/* Name (editable) */}
        {editing ? (
          <form onSubmit={(e) => { e.preventDefault(); handleSubmit(); }} className="flex items-center gap-2 min-w-0">
            <input
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={handleSubmit}
              autoFocus
              className="vz-input"
              style={{ fontSize: 14, fontWeight: 600, padding: "4px 8px" }}
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={() => { setEditValue(name ?? ""); setEditing(true); }}
            className="flex items-center gap-1.5 truncate min-w-0"
            style={{
              fontSize: 14, fontWeight: 600,
              color: "var(--vz-ink)",
              background: "none", border: 0, padding: 0,
              cursor: "pointer",
              letterSpacing: "-0.01em",
            }}
          >
            <span className="truncate">{name ?? "Untitled"}</span>
            <Pencil className="w-3 h-3 shrink-0" style={{ color: "var(--vz-muted-2)" }} />
          </button>
        )}

        {/* Session ID badge + model readout removed — the id is internal
            chrome and the model picker already lives in the composer footer. */}
      </div>

      <div className="flex items-center gap-1.5 text-xs shrink-0">
        {/* The pip beside the name says the rest; a lost connection says it twice. */}
        {!connected && (
          <span title="Disconnected" aria-label="Disconnected" style={{ display: "inline-flex", color: "var(--vz-fail)" }}>
            <WifiOff className="w-3.5 h-3.5" />
          </span>
        )}

        {profileName && (
          <span
            className="vz-wsh-profile"
            title={`Agent: ${profileName}`}
            style={{
              fontFamily: "var(--vz-font-mono)",
              fontSize: 11,
              fontWeight: 600,
              color: "var(--vz-sodium)",
              background: "var(--vz-sodium-08)",
              border: "1px solid var(--vz-sodium-25)",
              padding: "2px 8px",
              borderRadius: 5,
              letterSpacing: "0.02em",
              flexShrink: 0,
            }}
          >
            {profileName}
          </span>
        )}

        {attachedTunnel && (
          <span title={`Agent traffic routed via VPN tunnel "${attachedTunnel.name}"`} style={{ display: "inline-flex" }}>
            <Pill tone="ok">
              <Shield className="w-3 h-3 sm:mr-1" style={{ display: "inline-block", verticalAlign: "-2px" }} />
              <span className="hidden sm:inline">VPN: {attachedTunnel.name}</span>
            </Pill>
          </span>
        )}

        {sessionId && profileIdForSlot && headerSlots.map((slot) => {
          const SlotComp = slot.component;
          return (
            <SlotComp
              key={slot.id}
              workspace={{
                session_id: sessionId,
                profile_id: profileIdForSlot,
                attached_tunnel: attachedTunnel ?? null,
              }}
            />
          );
        })}

        <button
          type="button"
          onClick={onToggleTools}
          className="vz-action-btn vz-wsh-tools"
          aria-pressed={!toolsHidden}
          aria-label="Tool calls"
          title={`${toolsHidden ? "Show" : "Hide"} tool calls (${MOD}.)`}
          style={{ position: "relative" }}
        >
          <Wrench className="w-3.5 h-3.5" />
          {toolsHidden && (
            <span aria-hidden="true" style={{ position: "absolute", width: 18, height: 1.5, borderRadius: 1, background: "currentColor", transform: "rotate(45deg)" }} />
          )}
        </button>

        <button
          type="button"
          onClick={onTogglePanel}
          className="vz-action-btn"
          data-active={panelOpen ? "true" : undefined}
          style={{
            width: "auto", padding: "0 8px", gap: 5, fontSize: 12,
            color: panelOpen ? "var(--vz-sodium)" : "var(--vz-muted)",
            background: panelOpen ? "var(--vz-sodium-08)" : "transparent",
          }}
          title={panelOpen ? "Hide Deck" : "Show Deck"}
        >
          {panelOpen ? <PanelRightClose className="w-3 h-3" /> : <PanelRightOpen className="w-3 h-3" />}
          <span className="vz-wsh-label">Deck</span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="vz-action-btn" aria-label="More" title="More">
              {convoCopied
                ? <Check className="w-4 h-4" style={{ color: "var(--vz-ok)" }} />
                : <EllipsisVertical className={restarting ? "w-4 h-4 animate-pulse" : "w-4 h-4"} />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64"
            // The menu gives the focus back to its button; typing belongs in the terminal.
            onCloseAutoFocus={(e) => { if (toTerminal.current) e.preventDefault(); toTerminal.current = false; }}
          >
            <DropdownMenuItem onSelect={onToggleTools}>
              <Wrench /> {toolsHidden ? "Show" : "Hide"} tool calls
              <DropdownMenuShortcut className="hidden sm:inline">{MOD}.</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { toTerminal.current = true; onOpenTerminal(); }}>
              <SquareTerminal /> Open terminal
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void copyConversation()}>
              <Copy /> Copy chat
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportAsMarkdown(messages, workspaceName)}>
              <Download /> Export as Markdown
            </DropdownMenuItem>
            {sessionId && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={restarting} onSelect={() => setConfirmRestart(true)}>
                  <RotateCw /> {restarting ? "Restarting…" : "Restart container…"}
                </DropdownMenuItem>
              </>
            )}
            {(sessionUsage.in > 0 || sessionUsage.out > 0) && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel
                  className="flex justify-between font-normal"
                  title={`Input ${sessionUsage.in.toLocaleString()} · output ${sessionUsage.out.toLocaleString()} tokens`}
                  style={{ fontFamily: "var(--vz-font-mono)", fontSize: 11, color: "var(--vz-muted)" }}
                >
                  <span>This chat</span>
                  <span>
                    ↑ {fmtTokens(sessionUsage.in)} ↓ {fmtTokens(sessionUsage.out)}
                    {sessionUsage.cost > 0 && ` · $${sessionUsage.cost.toFixed(sessionUsage.cost < 0.01 ? 4 : 2)}`}
                  </span>
                </DropdownMenuLabel>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
    {/* Outside: a size container would hold a fixed dialog in the bar. */}
    <Confirm
      open={confirmRestart}
      title="Restart the container?"
      body="Programs running in it stop. The chat is kept, and network changes apply. It resumes on your next message."
      confirmLabel="Restart"
      onConfirm={() => void restart()}
      onCancel={() => setConfirmRestart(false)}
    />
    </>
  );
}
