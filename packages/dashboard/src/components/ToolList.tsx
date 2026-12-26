/**
 * The tools an agent can use, as a plain list of switches: the standard set
 * first, everything else folded under "More tools". Searching looks through
 * both, by readable name, description or the tool's own name.
 */
import { useState, type ReactNode } from "react";
import { ChevronRight, X } from "lucide-react";
import { everyTool, FEWEST, flip, isCustomTool, MORE_SWITCHES, STANDARD_SWITCHES, toolsInUse, toSave, type ToolSwitch } from "../lib/tool-choice.js";

interface Props {
  value: string[];
  onChange: (tools: string[]) => void;
}

export function ToolList({ value, onChange }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");

  const inUse = toolsInUse(value);
  const isOn = (t: ToolSwitch) => t.tools.every((name) => inUse.includes(name));
  const custom = value.filter(isCustomTool);

  const q = query.trim().toLowerCase();
  const matches = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const found = (t: ToolSwitch) => matches(t.label, t.description, ...t.tools);
  const standard = STANDARD_SWITCHES.filter(found);
  const more = MORE_SWITCHES.filter(found);
  const customFound = custom.filter((name) => matches(name));
  const moreOn = MORE_SWITCHES.filter(isOn).length + custom.length;

  const addCustom = () => {
    const name = customInput.trim();
    if (name && !inUse.includes(name)) onChange(toSave([...inUse, name]));
    setCustomInput("");
  };

  const row = (t: ToolSwitch) => {
    const on = isOn(t);
    // The last built-in tool can't go: none at all means the standard set.
    const locked = on && flip(value, t.tools) === value;
    return (
      <label key={t.label} className="vz-toggle" title={locked ? "An agent needs at least one tool" : t.tools.join(", ")} style={{ ...ROW, cursor: locked ? "default" : "pointer" }}>
        <Words label={t.label} description={t.description} />
        <input type="checkbox" role="switch" checked={on} disabled={locked} onChange={() => onChange(flip(value, t.tools))} />
        <span className="vz-toggle__track" style={{ opacity: locked ? 0.5 : 1 }}><span className="vz-toggle__thumb" /></span>
      </label>
    );
  };

  return (
    <div>
      <p style={{ fontSize: 12, color: "var(--vz-muted)", margin: "0 0 12px" }}>
        Every tool you add makes the first reply slower on small or self-hosted models.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 4 }}>
        <input
          type="search"
          className="vz-input"
          aria-label="Search tools"
          placeholder="Search tools…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: "1 1 180px", maxWidth: 280, fontSize: 13, padding: "6px 10px" }}
        />
        <div style={{ marginLeft: "auto", display: "flex", gap: 16, flexWrap: "wrap" }}>
          <button type="button" style={ACTION} onClick={() => onChange([...everyTool(), ...custom])}>Select all</button>
          <button type="button" style={ACTION} title="Leaves one on: an agent needs at least one tool" onClick={() => onChange([FEWEST, ...custom])}>Deselect all</button>
          <button type="button" style={ACTION} onClick={() => onChange(custom.length > 0 ? [...toolsInUse([]), ...custom] : [])}>Reset to standard</button>
        </div>
      </div>

      {standard.map(row)}

      {!q && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ ...PLAIN, ...ROW, gap: 8, fontSize: 14, fontWeight: 500, color: "var(--vz-ink)" }}>
          <ChevronRight size={14} style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform var(--vz-fast) var(--vz-ease)" }} />
          More tools
          <span style={{ fontWeight: 400, fontSize: 12.5, color: "var(--vz-muted)" }}>
            {moreOn > 0 ? `${moreOn} on` : MORE_SWITCHES.length}
          </span>
        </button>
      )}

      {(open || q) && (
        <>
          {more.map(row)}
          {customFound.map((name) => (
            <div key={name} style={ROW}>
              <Words label={name} description="Added by name" />
              <button type="button" aria-label={`Remove ${name}`} title="Remove" onClick={() => onChange(toSave(inUse.filter((t) => t !== name)))} style={{ ...PLAIN, padding: 8, lineHeight: 0, color: "var(--vz-muted)" }}>
                <X size={14} />
              </button>
            </div>
          ))}
        </>
      )}
      {open && !q && (
        <input
          type="text"
          className="vz-input"
          aria-label="Add a tool by name"
          placeholder="Add a tool by name…"
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            addCustom();
          }}
          onBlur={addCustom}
          style={{ maxWidth: 280, fontSize: 13, padding: "6px 10px", marginTop: 12 }}
        />
      )}
      {q && standard.length + more.length + customFound.length === 0 && (
        <p style={{ fontSize: 13, color: "var(--vz-muted)", margin: "12px 0 0" }}>No tool matches “{query.trim()}”.</p>
      )}
    </div>
  );
}

function Words({ label, description }: { label: ReactNode; description: string }) {
  return (
    <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
      <span style={{ display: "block", fontSize: 14, color: "var(--vz-ink)" }}>{label}</span>
      <span style={{ display: "block", fontSize: 12.5, color: "var(--vz-muted)" }}>{description}</span>
    </span>
  );
}

const ROW = { position: "relative", display: "flex", alignItems: "center", gap: 16, width: "100%", padding: "10px 0", borderBottom: "1px solid var(--vz-border)" } as const;
const PLAIN = { background: "transparent", border: 0, padding: 0, cursor: "pointer", fontFamily: "inherit", textAlign: "left" } as const;
const ACTION = { ...PLAIN, padding: "4px 0", fontSize: 12.5, color: "var(--vz-muted)" } as const;
