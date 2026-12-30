import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Image, FileText, Loader2, Target, Check, Copy, BookOpen, Clock } from "lucide-react";
import { type ChatMessage, type ParsedTable, ToolBlock, MarkdownContent, replyStart, detectCSV, TableView, extractCitations, isHiddenTool, opensItself } from "./ChatCore.js";
import { ToolGroup } from "./ToolGroup.js";
import { withAnsweredQuestions } from "../lib/answered-questions.js";
import { groupToolCalls, type ToolCall } from "../lib/tool-groups.js";
import { ResponseFeedback } from "./ResponseFeedback.js";
import { DocViewerModal, type DocViewerTarget } from "./DocViewerModal.js";
import {
  fetchProfileDocuments, fetchWorkspaceDocuments,
  profileDocumentRawUrl, workspaceDocumentRawUrl,
} from "../api/client.js";
import { useOptionalUser } from "../contexts/UserContext.js";
import { useTheme } from "../hooks/useTheme.js";
import { Button, WordmarkText } from "../brand/components.js";
import { agentLabel, HOUSE_NAME } from "../lib/agent-name.js";

/** Compact token count: 1234 → "1.2k", 980 → "980". */
function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
}

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** Match how the orchestrator names files under /knowledge, so /knowledge refs
 *  and model-cited filenames resolve back to the stored document. */
function sanitizeDocName(n: string): string {
  return n.replace(/[^a-zA-Z0-9._-]/g, "_") || "document";
}

function initialOf(name?: string): string {
  if (!name) return "U";
  const first = name.trim()[0];
  return (first ?? "U").toUpperCase();
}

// Avatar column width (28px) + gap (12px) — content rows below the header
// indent to this width so they line up under the name, like the template.
const ROW_INDENT = 40;

const starts = new WeakMap<ChatMessage, { content: string; start: string }>();
/** replyStart of what is shown, worked out once: the list is drawn at each word of an answer. */
function startOf(m: ChatMessage): string {
  const known = starts.get(m);
  if (known?.content === m.content) return known.start;
  const start = replyStart(extractCitations(m.content).text);
  starts.set(m, { content: m.content, start });
  return start;
}

/** Best-effort filename from an image URL (strips query + path). */
function nameFromUrl(url: string): string {
  if (url.startsWith("data:")) return "image";
  try {
    const path = new URL(url, window.location.origin).pathname;
    return decodeURIComponent(path.split("/").pop() || "image") || "image";
  } catch {
    return "image";
  }
}

/** Best-effort image media type from a URL's extension. */
function mediaTypeFromUrl(url: string): string {
  const m = /data:([^;]+)[;,]/.exec(url);
  if (m) return m[1];
  const ext = (nameFromUrl(url).match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
  if (!ext) return "image/png";
  if (ext === "jpg") return "image/jpeg";
  if (ext === "svg") return "image/svg+xml";
  return `image/${ext}`;
}

function MsgRow({
  avatar,
  name,
  time,
  children,
  trailing,
  divider = false,
  compact = false,
  anchorId,
}: {
  avatar: React.ReactNode;
  name: React.ReactNode;
  time: Date;
  children: React.ReactNode;
  trailing?: React.ReactNode;
  divider?: boolean;
  /** DOM id for the row wrapper — used as a scroll anchor by the thread navigator. */
  anchorId?: string;
  // When true, suppress the avatar/name/time header row and render the
  // body directly — useful for stacking content rows under a single
  // shared header (e.g. multiple agent events in one turn).
  compact?: boolean;
}) {
  return (
    <div
      id={anchorId}
      className="group/msg animate-[fadeIn_0.2s_ease-out]"
      style={{
        padding: compact ? "0 0 14px 0" : "14px 0",
        borderBottom: divider ? "1px solid var(--vz-border)" : "0",
      }}
    >
      {!compact && (
        <div className="flex items-center gap-3">
          <div className="shrink-0">{avatar}</div>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--vz-ink)", lineHeight: 1 }}>
            {name}
          </span>
          <span
            style={{
              fontFamily: "var(--vz-font-mono)",
              fontSize: 11,
              color: "var(--vz-muted-2)",
              letterSpacing: "0.03em",
              lineHeight: 1,
            }}
          >
            {formatClockTime(time)}
          </span>
          {trailing && <span className="ml-auto">{trailing}</span>}
        </div>
      )}
      {/* Body indents under the header so it aligns with the name. */}
      <div style={{ marginTop: compact ? 0 : 8, paddingLeft: ROW_INDENT, color: "var(--vz-ink-2)" }}>
        {children}
      </div>
    </div>
  );
}

/**
 * Renders just the agent avatar/name/time header — same look as the header
 * inside MsgRow. Used at the start of an agent turn that begins with a
 * tool call (so the tool card visually sits *under* the agent's identity
 * instead of orphaned next to the page margin).
 */
function AgentHeaderStrip({ agent, time, copyText }: { agent: string; time: Date; copyText?: string }) {
  return (
    <div
      className="group/msg animate-[fadeIn_0.2s_ease-out]"
      style={{ padding: "14px 0 8px 0" }}
    >
      <div className="flex items-center gap-3">
        <div className="shrink-0"><AgentAvatar name={agent} /></div>
        <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1 }}>
          <AgentName name={agent} />
        </span>
        <span
          style={{
            fontFamily: "var(--vz-font-mono)",
            fontSize: 11,
            color: "var(--vz-muted-2)",
            letterSpacing: "0.03em",
            lineHeight: 1,
          }}
        >
          {formatClockTime(time)}
        </span>
        {copyText && (
          <span className="ml-auto opacity-0 group-hover/msg:opacity-100 transition-opacity">
            <CopyMsgButton text={copyText} />
          </span>
        )}
      </div>
    </div>
  );
}

/** Small hover copy-to-clipboard button for a single message's text. */
function CopyMsgButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title="Copy message"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch { /* clipboard unavailable — no-op */ }
      }}
      style={{
        display: "inline-grid", placeItems: "center",
        width: 22, height: 22, borderRadius: 5,
        background: "transparent", border: "none",
        color: copied ? "var(--vz-ok)" : "var(--vz-muted-2)",
        cursor: "pointer",
      }}
    >
      {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
    </button>
  );
}

function UserAvatar({ letter }: { letter: string }) {
  return (
    <div
      style={{
        width: 28, height: 28, borderRadius: 7,
        display: "grid", placeItems: "center",
        background: "var(--vz-mute)",
        border: "1px solid var(--vz-border)",
        color: "var(--vz-ink-3)",
        fontSize: 12, fontWeight: 600,
        fontFamily: "var(--vz-font-sans)",
      }}
      aria-hidden="true"
    >
      {letter}
    </div>
  );
}

/** The agent's own name; vonzio's is its wordmark. */
function AgentName({ name }: { name: string }) {
  return name === HOUSE_NAME ? <WordmarkText /> : <>{name}</>;
}

function AgentAvatar({ name }: { name: string }) {
  return (
    <div
      style={{
        width: 28, height: 28, borderRadius: 7,
        display: "grid", placeItems: "center",
        background: "var(--vz-sodium-08)",
        border: "1px solid var(--vz-sodium-25)",
        color: "var(--vz-sodium)",
        fontSize: 13, fontWeight: 700,
        fontFamily: "var(--vz-font-mono)",
        letterSpacing: "-0.02em",
      }}
      aria-hidden="true"
    >
      {name === HOUSE_NAME ? "v" : initialOf(name)}
    </div>
  );
}

/** Fetches a CSV file from the container and renders as a table */
function RemoteCSVTable({ containerId, filePath, title }: { containerId: string; filePath: string; title?: string }) {
  const [table, setTable] = useState<ReturnType<typeof detectCSV>>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const shortId = containerId.slice(0, 12);
    const url = `/preview/${shortId}/files${filePath.startsWith("/") ? filePath : `/${filePath}`}`;
    fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.text(); })
      .then((text) => {
        const parsed = detectCSV(text);
        if (parsed) setTable(parsed);
        else setError("File is not valid CSV");
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [containerId, filePath]);

  if (loading) {
    return (
      <div
        className="flex items-center justify-center py-4 rounded-lg"
        style={{ color: "var(--vz-muted-2)", border: "1px solid var(--vz-border)" }}
      >
        <Loader2 className="w-4 h-4 animate-spin mr-2" />
        <span className="text-xs">Loading table...</span>
      </div>
    );
  }
  if (error || !table) return null;
  return (
    <div
      className="rounded-lg overflow-hidden text-[11px]"
      style={{ border: "1px solid var(--vz-border)" }}
    >
      <TableView table={table} title={title} />
    </div>
  );
}

/** Extract a .csv file path from a Bash command, Write tool, or tool output */
function extractCSVFilePath(call: ToolCall): string | null {
  // Write tool: check file_path directly
  if (call.tool === "Write" && call.input?.file_path) {
    const fp = call.input.file_path as string;
    if (/\.csv$/i.test(fp)) return fp;
  }

  // Bash tool: find any /workspace/output/*.csv path in the command (covers shell redirection, Python open(), etc.)
  if (call.tool === "Bash" && call.input?.command) {
    const cmd = call.input.command as string;
    const match = cmd.match(/(\/workspace\/www\/[^\s"',;|&)]+\.csv)/i);
    if (match) return match[1];
  }

  // Check tool output for file paths
  try {
    const parsed = JSON.parse((call.output ?? ""));
    const stdout = (parsed?.stdout ?? "") as string;
    const match = stdout.match(/(\/workspace\/www\/[^\s"',;|&)]+\.csv)/i);
    if (match) return match[1];
  } catch { /* ignore */ }

  return null;
}

/** The table a Bash, Read or Write call came back with, if any. */
function tableOf(call: ToolCall): { table: ParsedTable; name: string } | { path: string; name: string } | null {
  if (call.output === undefined || call.failed || !["Bash", "Read", "Write"].includes(call.tool)) return null;
  let text = call.output;
  try {
    const parsed = JSON.parse(text);
    text = parsed?.stdout || parsed?.file?.content || parsed?.content || text;
  } catch { /* use raw */ }
  const table = typeof text === "string" ? detectCSV(text) : null;
  if (table) {
    const name = (call.input?.file_path as string)?.split("/").pop()
      ?? (call.input?.command as string)?.match(/([^\s/]+\.csv)/i)?.[1]
      ?? "Output";
    return { table, name };
  }
  // A .csv file was written: it is fetched and shown.
  const path = extractCSVFilePath(call);
  return path ? { path, name: path.split("/").pop() ?? "data.csv" } : null;
}

/** The agent's plan, waiting for a yes: shown even when tool calls are hidden. */
const isPlan = (call: ToolCall) => call.tool === "ExitPlanMode";

/** Files, images, tables and diagrams are there to be seen. Edits fold: there
 *  can be dozens, and each is a click away. */
const standsAlone = (call: ToolCall) =>
  isPlan(call) || !!tableOf(call) || (!call.failed && call.tool !== "Edit" && opensItself(call.tool, call.input, call.output));

export function MessageList({
  messages: received,
  showTools,
  streaming,
  working = false,
  containerId,
  profileId,
  agentName,
  sessionId,
  onContinue,
}: {
  messages: ChatMessage[];
  showTools: boolean;
  streaming: boolean;
  /** The agent is on a turn: its last tool calls may still be running. */
  working?: boolean;
  containerId: string | null;
  profileId?: string;
  /** Who is replying. Left out by the public embed, which shows vonzio. */
  agentName?: string;
  /** Workspace session id — lets Source chips resolve to a doc + open it. */
  sessionId?: string | null;
  /** Have the agent go on after the server stopped it. */
  onContinue?: () => void;
}) {
  const messages = useMemo(() => withAnsweredQuestions(received), [received]);
  // Two replies can be the same: their blocks still run apart.
  const repeats = useMemo(() => {
    const seen = new Map<string, number>();
    return new Map(messages.filter((m) => m.role === "assistant").map((m) => {
      const start = startOf(m);
      const n = seen.get(start) ?? 0;
      seen.set(start, n + 1);
      return [m.id, n] as const;
    }));
  }, [messages]);
  const agent = agentLabel(agentName);
  const [sourceViewer, setSourceViewer] = useState<DocViewerTarget | null>(null);

  // Sent images arrive as base64 data URLs. Rendering them (and re-opening
  // them in the viewer) re-base64-decodes a multi-MB string on the main thread
  // every time — slow to open the lightbox and janky when the list re-renders.
  // Decode each ONCE into a blob: object URL (cached by data URL), so thumbnails
  // and the viewer reuse the same already-decoded Blob. Revoked on unmount.
  const objectUrlCache = useRef<Map<string, string>>(new Map());
  const asObjectUrl = useCallback((src: string): string => {
    if (!src.startsWith("data:")) return src;
    const hit = objectUrlCache.current.get(src);
    if (hit) return hit;
    try {
      const comma = src.indexOf(",");
      const mime = /data:([^;]+)/.exec(src.slice(0, comma))?.[1] ?? "application/octet-stream";
      const bin = atob(src.slice(comma + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      objectUrlCache.current.set(src, url);
      return url;
    } catch {
      return src;
    }
  }, []);
  useEffect(() => {
    const cache = objectUrlCache.current;
    return () => { for (const u of cache.values()) URL.revokeObjectURL(u); };
  }, []);

  // Re-render every 30s so relative timestamps update
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // MessageList renders in two contexts: the authenticated dashboard
  // (UserContext.Provider wraps everything) AND the public /chat embed
  // route (no provider, no session). Fall back to a generic "U" when
  // the user is anonymous; the embed has no identity to display anyway.
  const user = useOptionalUser();
  const userInitial = initialOf(user?.name || user?.email);
  const { surface } = useTheme();
  const proseClass = surface === "paper" ? "prose" : "prose prose-invert";

  // Render messages in ARRIVAL order — no per-turn reordering.
  //
  // A previous version partitioned each turn into [tools, texts, system],
  // forcing every tool call above every text bubble. That was a workaround
  // for a streaming bug (post-tool tokens overwrote the pre-tool bubble in
  // place — fixed in useWorkspaceChat: each tool boundary now ends the
  // streaming segment) and it actively broke faithful rendering: the model's
  // plan text ("I'll build…") emitted BEFORE its first tool call rendered
  // below it, and interleaved text→tool→text narration was flattened into
  // [all tools][all texts]. The event log (per-session JSONL) is the ordering
  // source of truth and both the live relay and replay deliver it in order —
  // so arrival order IS chronological order. Don't reorder here.
  const orderedMessages = messages;
  const items = useMemo(
    () => groupToolCalls(messages, { hidden: isHiddenTool, standsAlone }).filter((i) => showTools || i.kind === "message" || i.calls.some(isPlan)),
    [messages, showTools],
  );

  // First thing shown of each agent turn: it carries the agent's name and time.
  const turnStarters = useMemo(() => {
    const starters = new Map<string, Date>();
    let pendingStart = true;
    for (const item of items) {
      if (item.kind === "message" && item.message.role === "user") {
        pendingStart = true;
      } else if (pendingStart) {
        if (item.kind === "message") starters.set(item.message.id, item.message.timestamp);
        else starters.set(item.key, item.calls[0].start);
        pendingStart = false;
      }
    }
    return starters;
  }, [items]);

  // Per-turn knowledge "Sources": derived from the agent's actual Read calls on
  // /knowledge files within the turn (ground truth — not the model self-citing,
  // which can hallucinate). Keyed by the turn's LAST assistant message id, so a
  // "Sources: …" footer renders under the answer. INDEX.md (the manifest) is
  // excluded — reading it isn't using a source.
  const turnSources = useMemo(() => {
    const map = new Map<string, Array<{ name: string; pages: number[] }>>();
    let start = 0;
    // Match any /knowledge/<file> reference in a tool's input. Covers Read
    // (file_path), Bash (`pdftotext /knowledge/x.pdf -` — how non-Anthropic
    // models read PDFs), and Grep (path). INDEX.md is the manifest, not a source.
    const KNOWLEDGE_REF = /\/knowledge\/([A-Za-z0-9._-]+)/g;
    const flush = (end: number) => {
      let lastAssistant: string | null = null;
      const byFile = new Map<string, Set<number>>(); // name → page numbers
      const note = (name: string | undefined, pages: number[] = []) => {
        if (!name || name === "INDEX.md") return;
        if (!byFile.has(name)) byFile.set(name, new Set());
        for (const p of pages) byFile.get(name)!.add(p);
      };
      for (let j = start; j < end; j++) {
        const m = orderedMessages[j];
        if (m.role === "assistant") lastAssistant = m.id;
        if (m.role !== "tool_use" || !m.toolInput) continue;
        const ti = m.toolInput;
        // Read carries a precise file_path + pages — the strongest signal.
        const fp = ti.file_path;
        if (m.tool === "Read" && typeof fp === "string" && fp.startsWith("/knowledge/")) {
          const pages = String(ti.pages ?? "").match(/\d+/g)?.map(Number) ?? [];
          note(fp.slice("/knowledge/".length), pages);
        } else {
          // Any other tool (Bash pdftotext, Grep) referencing /knowledge.
          const blob = JSON.stringify(ti);
          for (const match of blob.matchAll(KNOWLEDGE_REF)) note(match[1]);
        }
      }
      if (lastAssistant && byFile.size > 0) {
        map.set(lastAssistant, Array.from(byFile, ([name, pages]) => ({
          name, pages: Array.from(pages).sort((a, b) => a - b),
        })));
      }
    };
    for (let i = 0; i < orderedMessages.length; i++) {
      if (orderedMessages[i].role === "user" && i > start) { flush(i); start = i; }
    }
    flush(orderedMessages.length);
    return map;
  }, [orderedMessages]);

  // Resolve /knowledge filenames → the actual doc (for click-to-view). Built
  // from the workspace's agent + workspace docs; names are sanitized to match
  // how the orchestrator writes them under /knowledge.
  const [docMap, setDocMap] = useState<Map<string, { scope: "profile" | "workspace"; id: string; docId: string; media_type: string; name: string }>>(new Map());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map = new Map<string, { scope: "profile" | "workspace"; id: string; docId: string; media_type: string; name: string }>();
      try {
        if (profileId) {
          for (const d of await fetchProfileDocuments(profileId)) {
            map.set(sanitizeDocName(d.name), { scope: "profile", id: profileId, docId: d.id, media_type: d.media_type, name: d.name });
          }
        }
        if (sessionId) {
          for (const d of await fetchWorkspaceDocuments(sessionId)) {
            map.set(sanitizeDocName(d.name), { scope: "workspace", id: sessionId, docId: d.id, media_type: d.media_type, name: d.name });
          }
        }
      } catch { /* leave chips non-clickable on failure */ }
      if (!cancelled) setDocMap(map);
    })();
    return () => { cancelled = true; };
  }, [profileId, sessionId]);

  // Open a knowledge doc (by the filename the agent referenced) at a page.
  const openDoc = (file: string, page?: number | null) => {
    const doc = docMap.get(sanitizeDocName(file));
    if (!doc) return;
    setSourceViewer({
      url: doc.scope === "workspace"
        ? workspaceDocumentRawUrl(doc.id, doc.docId)
        : profileDocumentRawUrl(doc.id, doc.docId),
      mediaType: doc.media_type, name: doc.name, page: page ?? undefined,
    });
  };

  return (
    <>
      {items.map((item, itemIdx) => {
        const msgIdx = item.index;
        // All assistant text from this point to the end of the turn (next
        // user message) — what the per-turn copy button copies. Text only:
        // tool calls/results and system/goal cards are deliberately excluded.
        const turnTextFrom = (start: number): string => {
          const parts: string[] = [];
          for (let j = start; j < orderedMessages.length; j++) {
            const m = orderedMessages[j];
            if (m.role === "user") break;
            if (m.role === "assistant" && m.content) parts.push(m.content);
          }
          return parts.join("\n\n");
        };
        if (item.kind === "tools") {
          const started = turnStarters.get(item.key);
          const call = item.calls[0];
          const found = item.calls.length === 1 ? tableOf(call) : null;
          const table = found && ("table" in found || containerId) ? found : null;
          return (
            <React.Fragment key={item.key}>
              {started && <AgentHeaderStrip agent={agent} time={started} copyText={turnTextFrom(msgIdx) || undefined} />}
              <div style={{ paddingLeft: ROW_INDENT, paddingBottom: 14 }}>
                {!table ? (
                  <ToolGroup calls={item.calls} live={working && itemIdx === items.length - 1} containerId={containerId} />
                ) : (
                  <>
                    <ToolBlock tool={call.tool} input={call.input} containerId={containerId} />
                    {"table" in table ? (
                      <div
                        className="mt-1 overflow-hidden text-[11px]"
                        style={{ border: "1px solid var(--vz-border)", borderRadius: "var(--vz-radius-md)" }}
                      >
                        <TableView table={table.table} title={table.name} />
                      </div>
                    ) : containerId && (
                      <div className="mt-1">
                        <RemoteCSVTable containerId={containerId} filePath={table.path} title={table.name} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </React.Fragment>
          );
        }

        const msg = item.message;
        const turnStartTime = turnStarters.get(msg.id);
        const isTurnStart = !!turnStartTime;

        if (msg.role === "system" && msg.goal) {
          // Goal-loop verdict card (judge review / final outcome).
          const g = msg.goal;
          const stopTitles: Record<string, string> = {
            done: "Goal complete",
            max_iterations: "Stopped — continuation limit reached",
            budget: "Stopped — budget limit reached",
            no_progress: "Stopped — no further progress",
            judge_error: "Stopped — completion check unavailable",
            waiting_for_user: "Paused — waiting for your answer",
            agent_error: "Stopped — a turn failed",
          };
          const ok = g.done === true;
          const accent = ok ? "var(--vz-ok)" : "var(--vz-muted)";
          const title = g.kind === "eval"
            ? (ok ? "Goal met" : `Goal review · round ${(g.iteration ?? 0) + 1}`)
            : (stopTitles[g.reason ?? ""] ?? "Goal loop stopped");
          return (
            <div key={msg.id} className="py-2">
              <div
                style={{
                  border: "1px solid var(--vz-border)",
                  borderRadius: "var(--vz-radius-sm)",
                  background: "var(--vz-mute)",
                  padding: "8px 12px",
                  fontFamily: "var(--vz-font-sans)",
                  fontSize: 12.5,
                  color: "var(--vz-ink)",
                }}
              >
                <div className="flex items-center gap-1.5" style={{ fontWeight: 600 }}>
                  {ok
                    ? <Check className="w-3.5 h-3.5" style={{ color: accent }} />
                    : <Target className="w-3.5 h-3.5" style={{ color: accent }} />}
                  <span>{title}</span>
                  {g.kind === "stop" && typeof g.cost === "number" && (
                    <span style={{ marginLeft: "auto", fontWeight: 400, fontFamily: "var(--vz-font-mono)", fontSize: 11, color: "var(--vz-muted)" }}>
                      ${g.cost.toFixed(2)}
                    </span>
                  )}
                </div>
                {g.kind === "stop" && g.detail && (
                  <div style={{ marginTop: 4, color: "var(--vz-muted)" }}>{g.detail}</div>
                )}
                {g.kind === "eval" && g.rationale && (
                  <div style={{ marginTop: 4, color: "var(--vz-muted)" }}>{g.rationale}</div>
                )}
                {g.kind === "eval" && !ok && g.missing && g.missing.length > 0 && (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 16, color: "var(--vz-muted)" }}>
                    {g.missing.map((m, i) => <li key={i} style={{ marginTop: 2 }}>{m}</li>)}
                  </ul>
                )}
              </div>
            </div>
          );
        }

        if (msg.role === "system" && msg.stopped) {
          return (
            <div key={msg.id} className="py-2">
              <div
                className="flex flex-wrap items-center gap-x-3 gap-y-2"
                style={{
                  border: "1px solid var(--vz-border)",
                  borderRadius: "var(--vz-radius-sm)",
                  background: "var(--vz-mute)",
                  padding: "8px 12px",
                  fontFamily: "var(--vz-font-sans)",
                  fontSize: 12.5,
                  color: "var(--vz-ink)",
                }}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--vz-muted)" }} />
                <span className="flex-1 min-w-0">{msg.content}</span>
                {onContinue && !working && msg === messages[messages.length - 1] && (
                  <Button size="sm" variant="ghost" onClick={onContinue}>Continue</Button>
                )}
              </div>
            </div>
          );
        }

        if (msg.role === "system") {
          return (
            <div key={msg.id} className="py-2">
              <div
                className="text-center"
                style={{
                  fontFamily: "var(--vz-font-mono)",
                  fontSize: 11,
                  color: "var(--vz-muted-2)",
                  letterSpacing: "0.04em",
                }}
              >
                {msg.content}
              </div>
            </div>
          );
        }

        if (msg.role === "user") {
          return (
            <MsgRow
              key={msg.id}
              anchorId={`vz-turn-${msg.id}`}
              avatar={<UserAvatar letter={userInitial} />}
              name="You"
              time={msg.timestamp}
              trailing={
                <CopyMsgButton
                  text={msg.content}
                  className="opacity-0 group-hover/msg:opacity-100 transition-opacity"
                />
              }
            >
              {msg.images && msg.images.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {msg.images.map((src, i) => {
                    // Names for image attachments arrive in order on msg.files
                    // (which also includes documents); line them up so the
                    // lightbox shows the real filename.
                    const imageNames = (msg.files ?? []).filter((f) => f.type === "image").map((f) => f.name);
                    const name = imageNames[i] ?? "image";
                    const mediaType = /^data:([^;]+);/.exec(src)?.[1] ?? "image/png";
                    const url = asObjectUrl(src);
                    return (
                      <img
                        key={i}
                        src={url}
                        alt={name}
                        title="Click to view"
                        onClick={() => setSourceViewer({ url, mediaType, name })}
                        className="rounded-md object-cover cursor-zoom-in transition-opacity hover:opacity-90"
                        style={{
                          maxWidth: 200,
                          maxHeight: 200,
                          border: "1px solid var(--vz-border)",
                        }}
                      />
                    );
                  })}
                </div>
              )}
              <div
                className="whitespace-pre-wrap"
                style={{ fontSize: 14, lineHeight: 1.6, color: "var(--vz-ink)" }}
              >
                {msg.content}
              </div>
              {msg.acceptanceCriteria && msg.acceptanceCriteria.length > 0 && (
                <div
                  className="mt-2 rounded-md"
                  style={{
                    fontSize: 12,
                    color: "var(--vz-ink-3)",
                    background: "var(--vz-mute)",
                    border: "1px solid var(--vz-border)",
                    padding: "6px 10px",
                  }}
                >
                  <div
                    className="inline-flex items-center gap-1.5 mb-1"
                    style={{
                      fontSize: 10.5, fontFamily: "var(--vz-font-mono)",
                      letterSpacing: "0.08em", textTransform: "uppercase",
                      color: "var(--vz-sodium)",
                    }}
                  >
                    <Target className="w-3 h-3" /> Acceptance criteria
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {msg.acceptanceCriteria.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
              {msg.files && msg.files.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {msg.files.map((f, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1.5"
                      style={{
                        fontSize: 11,
                        color: "var(--vz-muted)",
                        background: "var(--vz-mute)",
                        border: "1px solid var(--vz-border)",
                        padding: "2px 8px",
                        borderRadius: 5,
                      }}
                    >
                      {f.type === "image" ? <Image className="w-3 h-3" /> : <FileText className="w-3 h-3" />}
                      <span className="max-w-[180px] truncate">{f.name}</span>
                    </span>
                  ))}
                </div>
              )}
            </MsgRow>
          );
        }

        if (msg.role === "assistant") {
          const isLastStreaming = streaming && messages[messages.length - 1]?.id === msg.id;
          // Pull the agent's structured citation block out of the prose (parsed
          // into cards below; hidden from the rendered markdown).
          const { text: cleanContent, citations } = extractCitations(msg.content);
          // Compact when this assistant bubble isn't the turn-starter — a
          // tool call already emitted the agent header above it.
          const compact = !isTurnStart;
          return (
            <MsgRow
              key={msg.id}
              avatar={<AgentAvatar name={agent} />}
              name={<AgentName name={agent} />}
              time={msg.timestamp}
              compact={compact}
              trailing={
                !isLastStreaming ? (
                  <span className="flex items-center gap-1 opacity-0 group-hover/msg:opacity-100 transition-opacity">
                    {/* Copies the WHOLE turn's text (all segments), not just
                        this bubble — segments split at tool boundaries. */}
                    <CopyMsgButton text={turnTextFrom(msgIdx)} />
                    <ResponseFeedback
                      responseText={msg.content}
                      profileId={profileId}
                    />
                  </span>
                ) : undefined
              }
            >
              <div
                className={`${proseClass} prose-sm max-w-none [&_img]:cursor-zoom-in prose-pre:bg-[var(--vz-mute)] prose-pre:border prose-pre:border-[var(--vz-border)] prose-code:before:content-none prose-code:after:content-none [&_code]:text-[color:var(--vz-sodium)] [&_pre_code]:text-[color:var(--vz-ink-2)] [&_pre_code]:bg-transparent [&_pre_code]:border-0 [&_pre_code]:p-0 [&_a]:text-[color:var(--vz-sodium)] [&_a]:underline [&_a]:break-all hover:[&_a]:opacity-80 [&_h1]:text-[color:var(--vz-ink)] [&_h2]:text-[color:var(--vz-ink)] [&_h3]:text-[color:var(--vz-ink)] [&_h4]:text-[color:var(--vz-ink)] [&_strong]:text-[color:var(--vz-ink)] [&_blockquote]:not-italic [&_blockquote]:border-l-2 [&_blockquote]:border-[color:var(--vz-sodium)] [&_blockquote]:bg-[var(--vz-mute)] [&_blockquote]:rounded-r-md [&_blockquote]:px-4 [&_blockquote]:py-2 [&_blockquote]:my-3 [&_blockquote]:text-[color:var(--vz-ink-2)] [&_blockquote_p]:my-1 [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none`}
                style={{ fontSize: 14, lineHeight: 1.65, color: "var(--vz-ink)" }}
                // Open any agent-rendered markdown image in the media viewer
                // (same lightbox as uploaded attachments), instead of letting a
                // wrapping link navigate away.
                onClick={(e) => {
                  const el = e.target as HTMLElement;
                  if (el.tagName !== "IMG") return;
                  const url = (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
                  if (!url) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setSourceViewer({ url, mediaType: mediaTypeFromUrl(url), name: nameFromUrl(url) });
                }}
              >
                <MarkdownContent content={cleanContent} isStreaming={isLastStreaming} repeat={repeats.get(msg.id)} />
                {isLastStreaming && (
                  <span
                    className="inline-block ml-0.5 animate-pulse rounded-sm"
                    style={{ width: 6, height: 14, background: "var(--vz-sodium)", verticalAlign: "-2px" }}
                  />
                )}
              </div>
              {/* Citations. Prefer the agent's structured citations (file · page ·
                  section + quote); otherwise fall back to the deterministic
                  Sources chips derived from its tool calls. */}
              {citations.length > 0 ? (
                <div className="flex flex-col gap-1.5 mt-3">
                  <span
                    className="inline-flex items-center gap-1"
                    style={{ fontSize: 10.5, fontFamily: "var(--vz-font-mono)", letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--vz-muted-2)" }}
                  >
                    <BookOpen className="w-3 h-3" /> Sources
                  </span>
                  {citations.map((c, i) => {
                    const resolvable = docMap.has(sanitizeDocName(c.file));
                    return (
                      <button
                        key={`${c.file}-${i}`}
                        type="button"
                        onClick={resolvable ? () => openDoc(c.file, c.page) : undefined}
                        disabled={!resolvable}
                        className="text-left"
                        style={{
                          border: "1px solid var(--vz-border)",
                          borderRadius: "var(--vz-radius-sm)", background: "var(--vz-mute)",
                          padding: "6px 10px", cursor: resolvable ? "pointer" : "default",
                        }}
                        title={resolvable ? `Open ${c.file}${c.page ? ` · p.${c.page}` : ""}` : c.file}
                      >
                        <div className="flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--vz-ink-2)" }}>
                          <FileText className="w-3 h-3 shrink-0" style={{ color: "var(--vz-muted-2)" }} />
                          <span className="font-medium truncate">{c.file}</span>
                          {c.page != null && <span style={{ color: "var(--vz-muted-2)", fontFamily: "var(--vz-font-mono)" }}>· p.{c.page}</span>}
                          {c.section && <span className="truncate" style={{ color: "var(--vz-muted-2)" }}>· {c.section}</span>}
                        </div>
                        {c.quote && (
                          <div className="mt-1" style={{ fontSize: 11.5, color: "var(--vz-muted)", fontStyle: "italic", lineHeight: 1.4 }}>
                            “{c.quote}”
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : turnSources.has(msg.id) ? (
                <div className="flex flex-wrap items-center gap-1.5 mt-3">
                  <span
                    className="inline-flex items-center gap-1"
                    style={{ fontSize: 10.5, fontFamily: "var(--vz-font-mono)", letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--vz-muted-2)" }}
                  >
                    <BookOpen className="w-3 h-3" /> Sources
                  </span>
                  {turnSources.get(msg.id)!.map((src) => {
                    const doc = docMap.get(src.name);
                    const pageLabel = src.pages.length > 0
                      ? ` · ${src.pages.slice(0, 3).map((p) => `p.${p}`).join(", ")}${src.pages.length > 3 ? "…" : ""}`
                      : "";
                    const open = doc
                      ? () => setSourceViewer({
                          url: doc.scope === "workspace"
                            ? workspaceDocumentRawUrl(doc.id, doc.docId)
                            : profileDocumentRawUrl(doc.id, doc.docId),
                          mediaType: doc.media_type, name: doc.name,
                          page: src.pages[0],
                        })
                      : undefined;
                    return (
                      <button
                        key={src.name}
                        type="button"
                        onClick={open}
                        disabled={!open}
                        className="inline-flex items-center gap-1 max-w-[260px]"
                        style={{
                          fontSize: 11, color: "var(--vz-ink-3)",
                          background: "var(--vz-mute)", border: "1px solid var(--vz-border)",
                          padding: "2px 8px", borderRadius: 5,
                          cursor: open ? "pointer" : "default",
                        }}
                        title={open ? `Open ${src.name}${pageLabel}` : src.name}
                      >
                        <FileText className="w-3 h-3 shrink-0" style={{ color: "var(--vz-muted-2)" }} />
                        <span className="truncate">{src.name}</span>
                        {pageLabel && <span style={{ color: "var(--vz-muted-2)", fontFamily: "var(--vz-font-mono)" }}>{pageLabel}</span>}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {msg.usage && (msg.usage.input_tokens > 0 || msg.usage.output_tokens > 0) && (
                <div
                  className="flex items-center gap-2 mt-2"
                  style={{ fontSize: 10.5, fontFamily: "var(--vz-font-mono)", color: "var(--vz-muted-2)", letterSpacing: "0.03em" }}
                  title={`Input ${msg.usage.input_tokens.toLocaleString()} · Output ${msg.usage.output_tokens.toLocaleString()} tokens`}
                >
                  <span>↑ {formatTokens(msg.usage.input_tokens)}</span>
                  <span>↓ {formatTokens(msg.usage.output_tokens)}</span>
                  {msg.usage.billing !== "flat" && msg.usage.cost_usd > 0 && <span>· ${msg.usage.cost_usd < 0.01 ? msg.usage.cost_usd.toFixed(4) : msg.usage.cost_usd.toFixed(2)}</span>}
                </div>
              )}
            </MsgRow>
          );
        }

        return null;
      })}
      {sourceViewer && <DocViewerModal target={sourceViewer} onClose={() => setSourceViewer(null)} />}
    </>
  );
}
