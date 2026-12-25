/**
 * AgentPicker — who the next chat is with. Sits in the message box beside the
 * model, in the same style as ModelPicker, and opens upward like it.
 */
import { useEffect, useRef, useState } from "react";
import { Bot, Check, Sparkles } from "lucide-react";
import { Icon } from "../brand/components.js";
import { agentLabel } from "../lib/agent-name.js";
import type { ProfileSummary } from "../api/client.js";

/** Past this many agents, a search box is quicker than reading the list. */
const SEARCH_FROM = 7;

export function AgentPicker({ profiles, value, onChange, onBrowseTemplates }: {
  profiles: ProfileSummary[];
  value: string;
  onChange: (id: string) => void;
  onBrowseTemplates: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const current = profiles.find((p) => p.id === value);
  const q = query.trim().toLowerCase();
  const shown = profiles.filter((p) => !q || agentLabel(p.name).toLowerCase().includes(q) || p.name.toLowerCase().includes(q));

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const first = menuRef.current?.querySelector<HTMLElement>("input") ?? menuRef.current?.querySelector<HTMLElement>("[aria-checked=true]");
    first?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (id: string) => {
    setOpen(false);
    onChange(id);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
      e.preventDefault();
      if (shown[0]) pick(shown[0].id);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const stops = [...(menuRef.current?.querySelectorAll<HTMLElement>("input, button") ?? [])];
      const next = stops.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1);
      stops[Math.max(0, Math.min(stops.length - 1, next))]?.focus();
    }
  };

  return (
    <div ref={rootRef} style={{ position: "relative", display: "inline-block" }}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Choose an agent"
        aria-label={`Agent: ${agentLabel(current?.name)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          display: "inline-flex", alignItems: "center", gap: 5, padding: "2px 8px",
          borderRadius: "var(--vz-radius-sm)", background: "transparent", border: "1px solid transparent",
          color: "var(--vz-ink-3)", fontFamily: "var(--vz-font-mono)", fontSize: 11.5, fontWeight: 500,
          letterSpacing: "0.02em", cursor: "pointer",
        }}
      >
        <Bot size={13} style={{ flexShrink: 0 }} />
        <span style={{ maxWidth: "min(180px, 40vw)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {agentLabel(current?.name)}
        </span>
        <Icon.chevron width="11" height="11" />
      </button>

      {open && (
        <div
          ref={menuRef}
          className="vz-menu"
          role="menu"
          aria-label="Agents"
          onKeyDown={onKeyDown}
          style={{
            position: "absolute", bottom: "calc(100% + 4px)", left: 0,
            width: "min(280px, calc(100vw - 56px))", maxHeight: "min(50vh, 360px)", zIndex: 30,
            display: "flex", flexDirection: "column", padding: 0,
          }}
        >
          {profiles.length >= SEARCH_FROM && (
            <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid var(--vz-border)", flexShrink: 0 }}>
              <input
                type="text"
                className="vz-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search agents…"
                aria-label="Search agents"
                style={{ width: "100%", fontSize: 13, padding: "6px 10px" }}
              />
            </div>
          )}
          <div style={{ overflowY: "auto", flex: 1, padding: 6, display: "flex", flexDirection: "column", gap: 1 }}>
            {shown.length === 0 && (
              <div className="vz-menu__item" style={{ color: "var(--vz-muted-2)", cursor: "default" }}>No agents match</div>
            )}
            {shown.map((p) => (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={p.id === value}
                className="vz-menu__item"
                onClick={() => pick(p.id)}
              >
                <span className="truncate" style={{ flex: 1, minWidth: 0, textAlign: "left" }}>{agentLabel(p.name)}</span>
                {p.id === value && <Check size={13} style={{ flexShrink: 0, color: "var(--vz-sodium)" }} />}
              </button>
            ))}
          </div>
          <div style={{ padding: 6, borderTop: "1px solid var(--vz-border)", flexShrink: 0 }}>
            <button type="button" role="menuitem" className="vz-menu__item" onClick={onBrowseTemplates} style={{ width: "100%" }}>
              <Sparkles size={13} style={{ flexShrink: 0 }} /> New agent from a template
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
