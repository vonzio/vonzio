import { CONNECTED_EVENT } from "../lib/update-check.js";
import { useState, useRef, useEffect, useCallback } from "react";
import { type ChatMessage, nextId } from "../components/ChatCore.js";
import { isSameReply } from "../lib/preview-token.js";
import { parseAskUserInput, type Question } from "../lib/questions.js";

export type AgentStatus =
  | { state: "idle" }
  | { state: "waiting" }
  | { state: "thinking" }
  | { state: "tool"; tool: string }
  // Goal loop: the independent judge is verifying the workspace.
  | { state: "judging" };

export interface UseWorkspaceChatOptions {
  sessionId: string | null;
  profileId: string;
  onContainerIdChange?: (containerId: string) => void;
  /** `live` is false for a past event, sent again when a chat is opened. */
  onToolResult?: (tool: string, output: string, live: boolean) => void;
  onTitleUpdate?: (sessionId: string, name: string) => void;
  onAssistantMessage?: (text: string, live: boolean) => void;
  onTurnDone?: () => void;
  onLogEntry?: (entry: string) => void;
}

export function useWorkspaceChat({ sessionId, profileId, onContainerIdChange, onToolResult, onTitleUpdate, onAssistantMessage, onTurnDone, onLogEntry }: UseWorkspaceChatOptions) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [connected, setConnected] = useState(false);
  const [containerId, setContainerId] = useState<string | null>(null);
  const [containerName, setContainerName] = useState<string | null>(null);
  const [pendingQuestions, setPendingQuestions] = useState<Question[] | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatus>({ state: "idle" });

  const wsRef = useRef<WebSocket | null>(null);
  // --- Mobile-resilient connection: auto-reconnect + heartbeat. A backgrounded
  // tab (esp. mobile) suspends the page and kills the socket; without this the
  // composer stayed disabled until a full page refresh. ---
  const connectRef = useRef<() => void>(() => {});
  const shouldReconnectRef = useRef(true);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectDelayRef = useRef(1000);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pongTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A turn the user sent while the socket was down — flushed on reconnect.
  const pendingTurnRef = useRef<Record<string, unknown> | null>(null);
  const streamBufferRef = useRef("");
  // Tracks the id of the assistant bubble that's currently receiving streamed
  // tokens. On turn.done we look up THIS message specifically and replace its
  // content with the server's signed result_text — rather than blindly
  // replacing "the last assistant message" which fails when a user_message
  // or system entry arrives between the last token and turn.done.
  const streamingMsgIdRef = useRef<string | null>(null);
  // Content of the most recent full-text "text" event (replay / third-party
  // surfaces). Lets turn.done skip re-appending an identical result_text.
  const lastTextEventRef = useRef<string | null>(null);
  const suppressNextAssistantRef = useRef(false);
  const replayingRef = useRef(false);
  // Tracks the most recent AskUserQuestion seen during the current replay.
  // Cleared when a subsequent user_message arrives in replay (= the user
  // already answered). What's left here when replay_done fires is the
  // still-pending question we should restore as a clickable card.
  const replayPendingQuestionsRef = useRef<Question[] | null>(null);
  const sessionReadyResolveRef = useRef<((id: string) => void) | null>(null);
  // True between startSession() and the session.ready that answers it — the
  // window where a brand-new session has been requested but its id hasn't
  // propagated back into the `sessionId` prop yet.
  const startingSessionRef = useRef(false);
  // The id of a session WE just created via startSession(). The sessionId-change
  // effect uses it to SKIP resuming that session — it has no server history and
  // is already represented by the optimistic state (incl. attached image
  // previews the server doesn't echo back), which a replay would wipe.
  const freshSessionRef = useRef<string | null>(null);
  const currentSessionIdRef = useRef(sessionId);
  // Keep the ref in sync with the prop, but never let a transient null prop
  // (an empty "New Workspace" before its session id propagates) clobber a
  // session id we've already adopted from session.ready during a fresh start.
  if (sessionId) {
    currentSessionIdRef.current = sessionId;
    startingSessionRef.current = false;
  } else if (!startingSessionRef.current) {
    currentSessionIdRef.current = null;
  }

  const onContainerIdChangeRef = useRef(onContainerIdChange);
  onContainerIdChangeRef.current = onContainerIdChange;
  const onToolResultRef = useRef(onToolResult);
  onToolResultRef.current = onToolResult;
  const onTitleUpdateRef = useRef(onTitleUpdate);
  onTitleUpdateRef.current = onTitleUpdate;
  const onAssistantMessageRef = useRef(onAssistantMessage);
  onAssistantMessageRef.current = onAssistantMessage;
  const onTurnDoneRef = useRef(onTurnDone);
  onTurnDoneRef.current = onTurnDone;
  const onLogEntryRef = useRef(onLogEntry);
  onLogEntryRef.current = onLogEntry;

  const addSystem = useCallback((content: string) => {
    setMessages((prev) => [...prev, { id: nextId(), role: "system", content, timestamp: new Date() }]);
  }, []);

  const handleServerMessage = useCallback((msg: Record<string, unknown>) => {
    const isReplay = !!msg._replay;
    const eventTime = () => new Date((msg._ts as number) ?? (msg.ts as number) ?? Date.now());
    const log = (entry: string) => { if (!isReplay) onLogEntryRef.current?.(entry); };
    const ts = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

    // Cross-session guard: the WS connection stays subscribed to every
    // session visited (or started) during its lifetime, so events for OTHER
    // workspaces arrive here too. Without this, another workspace's tokens,
    // tool calls, and goal cards append into the currently-open timeline —
    // including into a fresh "New Workspace" that has no session id yet (where
    // currentSessionIdRef is null but an OLD session is still streaming).
    // session.ready is exempt — it fires while a NEW session is being created
    // and carries the id we're about to adopt.
    const msgSession = msg.session_id as string | undefined;
    if (
      msg.type !== "session.ready" &&
      msgSession &&
      msgSession !== currentSessionIdRef.current
    ) {
      return;
    }

    switch (msg.type) {
      case "session.replay_start":
        replayingRef.current = true;
        setMessages([]);
        streamBufferRef.current = "";
        streamingMsgIdRef.current = null;
        // Reset the "did we see an unanswered ask?" tracker for this
        // replay batch — it's repopulated as we walk the events.
        replayPendingQuestionsRef.current = null;
        // Also clear any pending question carried over from a prior
        // session render. The replay walk authoritatively decides
        // whether one is outstanding.
        setPendingQuestions(null);
        break;
      case "session.replay_done":
        replayingRef.current = false;
        // Restore the still-unanswered ask we found mid-replay (if any).
        // setPendingQuestions is React-state-only so calling it after
        // the message array is settled is the right ordering.
        if (replayPendingQuestionsRef.current) {
          setPendingQuestions(replayPendingQuestionsRef.current);
          replayPendingQuestionsRef.current = null;
        }
        log(`[${ts()}] Session resumed — replayed ${msg.last_seq ?? 0} events`);
        break;
      case "user_message":
        // During replay, a user_message arriving AFTER an AskUserQuestion
        // means the user already answered — clear the tracker so we don't
        // restore a stale question card at replay_done. Live messages just
        // append to the timeline.
        if (isReplay) replayPendingQuestionsRef.current = null;
        // The user_message event can carry attachments when it originates
        // from a non-dashboard surface (Telegram, Slack, future bots).
        // The dashboard's own send() optimistically renders locally so
        // these fields are only populated for inbound third-party events.
        setMessages((prev) => [...prev, {
          id: nextId(), role: "user", content: (msg.text as string) ?? "",
          timestamp: eventTime(),
          images: msg.images as string[] | undefined,
          files: msg.files as Array<{ name: string; type: "image" | "document" }> | undefined,
          acceptanceCriteria: msg.acceptance_criteria as string[] | undefined,
        }]);
        break;
      case "text": {
        const textContent = (msg.text as string) ?? "";
        // Remember the latest replayed/full-text segment so turn.done can
        // tell "this turn's text already rendered" and skip re-appending
        // its result_text (which would duplicate the final paragraph).
        lastTextEventRef.current = textContent;
        setMessages((prev) => [...prev, {
          id: nextId(), role: "assistant", content: textContent,
          timestamp: eventTime(),
        }]);
        if (textContent) onAssistantMessageRef.current?.(textContent, !isReplay);
        break;
      }
      case "queued":
        setAgentStatus((prev) => prev.state === "idle" ? { state: "waiting" } : prev);
        log(`[${ts()}] Task queued`);
        break;
      case "started":
        setAgentStatus((prev) => prev.state === "idle" || prev.state === "waiting" ? { state: "waiting" } : prev);
        if (msg.container_id) {
          const cid = msg.container_id as string;
          setContainerId(cid);
          if (msg.container_name) setContainerName(msg.container_name as string);
          onContainerIdChangeRef.current?.(cid);
          log(`[${ts()}] Container started: ${(msg.container_name as string) ?? cid.slice(0, 12)}`);
        }
        break;
      case "tool_use": {
        // End the current assistant segment at the tool boundary: clear the
        // buffer AND drop the streaming bubble id, so any text after the tool
        // starts a NEW bubble below the tool call (preserves order) instead of
        // overwriting the pre-tool text in its original position.
        // Remember the segment we just streamed so turn.done can dedup its
        // result_text against it. On the LIVE path no "text" event ever sets
        // lastTextEventRef (the server only relays tokens), so without this a
        // turn whose final action is a tool call would re-append result_text
        // as a duplicate bubble of text already streamed. Only overwrite with
        // a non-empty segment so an empty boundary clear doesn't wipe it.
        if (streamBufferRef.current) {
          lastTextEventRef.current = streamBufferRef.current;
          // What a plan mentions, such as an address, does not exist yet.
          if (!(msg.input as { plan?: unknown } | undefined)?.plan) onAssistantMessageRef.current?.(streamBufferRef.current, !isReplay);
        }
        streamBufferRef.current = "";
        streamingMsgIdRef.current = null;
        setStreaming(false);
        setAgentStatus({ state: "tool", tool: (msg.tool as string) ?? "" });
        const toolName = msg.tool as string;
        const toolId = msg.id as string | undefined;
        const toolInput = msg.input as Record<string, unknown>;
        const hasInput = toolInput && Object.keys(toolInput).length > 0;

        if (toolName === "AskUserQuestion" && hasInput) {
          const parsed = parseAskUserInput(toolInput);
          if (isReplay) {
            // Remember the latest AskUserQuestion seen during this
            // replay. If the user already answered it (a subsequent
            // user_message will arrive in the same replay batch), the
            // user_message handler clears this ref. What survives to
            // session.replay_done is the still-unanswered question
            // and we restore it as the active pending question card.
            if (parsed.length > 0) replayPendingQuestionsRef.current = parsed;
          } else {
            suppressNextAssistantRef.current = true;
            if (parsed.length > 0) setPendingQuestions(parsed);
          }
        }

        // Log tool use with brief input summary
        if (hasInput) {
          const inputSummary = Object.entries(toolInput)
            .map(([k, v]) => `${k}=${typeof v === "string" ? v.slice(0, 60) : JSON.stringify(v).slice(0, 60)}`)
            .join(", ");
          log(`[${ts()}] ▶ ${toolName}(${inputSummary.slice(0, 120)})`);
        } else {
          log(`[${ts()}] ▶ ${toolName}`);
        }

        setMessages((prev) => {
          // The call again, now with its full input.
          if (toolId && prev.some((m) => m.role === "tool_use" && m.toolId === toolId)) {
            return hasInput ? prev.map((m) => (m.role === "tool_use" && m.toolId === toolId ? { ...m, toolInput } : m)) : prev;
          }
          const last = prev[prev.length - 1];
          if (last?.role === "tool_use" && !toolId && last.tool === toolName && !last.toolInput?._ && hasInput) {
            return [...prev.slice(0, -1), { ...last, toolInput }];
          }
          return [...prev, {
            id: nextId(), role: "tool_use" as const, content: "",
            tool: toolName, toolInput: hasInput ? toolInput : undefined, toolId, timestamp: eventTime(),
          }];
        });
        break;
      }
      case "tool_result": {
        // Same as tool_use: end the assistant segment at the boundary so
        // post-tool text starts a fresh bubble in the right order.
        // Remember the segment we just streamed so turn.done can dedup its
        // result_text against it. On the LIVE path no "text" event ever sets
        // lastTextEventRef (the server only relays tokens), so without this a
        // turn whose final action is a tool call would re-append result_text
        // as a duplicate bubble of text already streamed. Only overwrite with
        // a non-empty segment so an empty boundary clear doesn't wipe it.
        if (streamBufferRef.current) {
          lastTextEventRef.current = streamBufferRef.current;
          onAssistantMessageRef.current?.(streamBufferRef.current, !isReplay);
        }
        streamBufferRef.current = "";
        streamingMsgIdRef.current = null;
        setStreaming(false);
        const toolOutput = (msg.output as string) ?? "";
        const resultTool = msg.tool as string;
        setMessages((prev) => [...prev, {
          id: nextId(), role: "tool_result", content: toolOutput,
          tool: resultTool, toolId: msg.id as string | undefined, toolFailed: msg.is_error === true, timestamp: eventTime(),
        }]);
        onToolResultRef.current?.(resultTool, toolOutput, !isReplay);
        const preview = toolOutput.replace(/\s+/g, " ").trim().slice(0, 120);
        log(`[${ts()}] ✓ ${resultTool}${preview ? `: ${preview}${toolOutput.length > 120 ? "…" : ""}` : ""}`);
        break;
      }
      case "token": {
        if (isReplay) break;
        if (suppressNextAssistantRef.current) break;
        setAgentStatus({ state: "thinking" });
        streamBufferRef.current += msg.text as string;
        // Taken now, not when React gets to it: a tool call that comes right
        // behind clears both, and the text would never be shown.
        const reply = streamBufferRef.current;
        const replyId = (streamingMsgIdRef.current ??= nextId());
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === replyId);
          if (idx === -1) return [...prev, { id: replyId, role: "assistant", content: reply, timestamp: new Date() }];
          const copy = prev.slice();
          copy[idx] = { ...copy[idx], content: reply };
          return copy;
        });
        setStreaming(true);
        break;
      }
      case "stream.sync": {
        // Reopened mid-reply: the whole text so far. Goes last, replacing a
        // bubble made from pieces that arrived during the replay.
        if (suppressNextAssistantRef.current) break;
        const text = msg.text as string;
        const oldId = streamingMsgIdRef.current;
        const newId = nextId();
        streamBufferRef.current = text;
        streamingMsgIdRef.current = newId;
        setMessages((prev) => [...prev.filter((m) => m.id !== oldId), { id: newId, role: "assistant", content: text, timestamp: new Date() }]);
        setAgentStatus({ state: "thinking" });
        setStreaming(true);
        break;
      }
      case "turn.continuing": {
        const continuation = msg.continuation as number;
        const maxCont = msg.max_continuations as number;
        log(`[${ts()}] Auto-continuing (${continuation}/${maxCont})`);
        // Flush current stream and add a system marker
        if (streamBufferRef.current) {
          onAssistantMessageRef.current?.(streamBufferRef.current, !isReplay);
        }
        streamBufferRef.current = "";
        // Each continuation gets its own bubble.
        streamingMsgIdRef.current = null;
        setMessages((prev) => [...prev, { id: nextId(), role: "system", content: `Auto-continuing (${continuation}/${maxCont})...`, timestamp: new Date() }]);
        setAgentStatus({ state: "thinking" });
        break;
      }

      case "goal_judging": {
        // A judge round started. End the current streaming segment (the
        // round's text is final — same boundary rule as tool calls, so the
        // NEXT round's tokens open a fresh bubble below the verdict card
        // instead of overwriting this one) and show a distinct status.
        // Remember the segment we just streamed so turn.done can dedup its
        // result_text against it. On the LIVE path no "text" event ever sets
        // lastTextEventRef (the server only relays tokens), so without this a
        // turn whose final action is a tool call would re-append result_text
        // as a duplicate bubble of text already streamed. Only overwrite with
        // a non-empty segment so an empty boundary clear doesn't wipe it.
        if (streamBufferRef.current) {
          lastTextEventRef.current = streamBufferRef.current;
          onAssistantMessageRef.current?.(streamBufferRef.current, !isReplay);
        }
        streamBufferRef.current = "";
        streamingMsgIdRef.current = null;
        setStreaming(false);
        setAgentStatus({ state: "judging" });
        log(`[${ts()}] Checking goal…`);
        break;
      }

      case "goal_eval": {
        // Independent judge verdict for one goal-loop round. Carries a
        // structured payload so MessageList renders a verdict card.
        const v = (msg.verdict ?? {}) as { done?: boolean; missing?: string[]; rationale?: string };
        const iteration = (msg.iteration as number) ?? 0;
        const label = v.done
          ? `✓ Goal met — ${v.rationale ?? ""}`.trim()
          : `Goal review (round ${iteration + 1}): not done — ${(v.missing && v.missing.length > 0) ? v.missing.join("; ") : (v.rationale ?? "continuing")}`;
        log(`[${ts()}] ${label}`);
        setMessages((prev) => [...prev, {
          id: nextId(), role: "system", content: label, timestamp: new Date(),
          goal: { kind: "eval", done: v.done, missing: v.missing, rationale: v.rationale, iteration },
        }]);
        // Not done → another agent round is about to start.
        if (!v.done) setAgentStatus({ state: "waiting" });
        break;
      }

      case "goal_stop": {
        // The goal loop ended — surface the reason + total cost.
        const reason = (msg.reason as string) ?? "stopped";
        // Flat-rate providers report a notional cost — show none.
        const cost = typeof msg.total_cost_usd === "number" && msg.billing !== "flat" ? msg.total_cost_usd : undefined;
        const human: Record<string, string> = {
          done: "Goal complete",
          max_iterations: "Stopped — reached the continuation limit",
          budget: "Stopped — reached the budget limit",
          no_progress: "Stopped — no further progress",
          judge_error: "Stopped — completion check unavailable",
          waiting_for_user: "Paused — waiting for your answer",
          agent_error: "Stopped — a turn failed",
        };
        const detail = typeof msg.detail === "string" ? msg.detail : undefined;
        const label = `${human[reason] ?? `Goal loop stopped (${reason})`}${cost !== undefined ? ` · $${cost.toFixed(2)}` : ""}`;
        log(`[${ts()}] ${label}${detail ? ` — ${detail}` : ""}`);
        setMessages((prev) => [...prev, {
          id: nextId(), role: "system", content: label, timestamp: new Date(),
          goal: { kind: "stop", done: reason === "done", reason, cost, detail },
        }]);
        break;
      }
      case "done":
      case "turn.done": {
        if (suppressNextAssistantRef.current) {
          suppressNextAssistantRef.current = false;
          setStreaming(false);
          setAgentStatus({ state: "idle" });
          streamBufferRef.current = "";
          streamingMsgIdRef.current = null;
          break;
        }
        const resultText = msg.result_text as string | undefined;
        const usage = msg.usage as { input_tokens: number; output_tokens: number; cost_usd: number; billing?: "metered" | "flat" } | undefined;
        // Dedup: when this turn's text already rendered as a "text" event
        // (replay path), appending result_text again duplicates the final
        // paragraph.
        const alreadyRendered =
          !!resultText && isSameReply(lastTextEventRef.current ?? "", resultText);
        lastTextEventRef.current = null;
        if (resultText && !streamBufferRef.current && !alreadyRendered) {
          // No streaming bubble — fresh assistant message (e.g. replay path).
          setMessages((prev) => [...prev, { id: nextId(), role: "assistant", content: resultText, timestamp: new Date(), usage }]);
          onAssistantMessageRef.current?.(resultText, !isReplay);
        } else if (streamBufferRef.current) {
          // Replace the streamed bubble's content with the server's polished
          // result_text. The streamed version has raw image URLs the browser
          // can't fetch; result_text has signed _pvt tokens injected so
          // inline images actually render. We target the streaming bubble by
          // its id — that survives intervening user/system messages, unlike
          // a "replace the last assistant" heuristic.
          const finalText = resultText ?? streamBufferRef.current;
          const targetId = streamingMsgIdRef.current;
          setMessages((prev) => {
            if (targetId) {
              const idx = prev.findIndex((m) => m.id === targetId);
              if (idx !== -1) {
                const copy = prev.slice();
                copy[idx] = { ...copy[idx], content: finalText, usage };
                return copy;
              }
            }
            // Fallback: streaming bubble disappeared (clear/replay). Append.
            return [...prev, { id: nextId(), role: "assistant", content: finalText, timestamp: new Date(), usage }];
          });
          onAssistantMessageRef.current?.(finalText, !isReplay);
        }
        setStreaming(false);
        setAgentStatus({ state: "idle" });
        streamBufferRef.current = "";
        streamingMsgIdRef.current = null;
        if (!isReplay) onTurnDoneRef.current?.();
        log(`[${ts()}] Turn complete`);
        break;
      }
      case "session.ready": {
        const sid = msg.session_id as string;
        // Adopt the new id immediately so this session's own tokens/tools (which
        // arrive before the `sessionId` prop round-trips) pass the cross-session
        // guard — but ONLY when WE initiated the start (startingSessionRef). The
        // WS is shared, so a foreign/background session.ready must not repoint
        // our ref and let that session's events leak into the open timeline.
        if (sid && startingSessionRef.current) {
          currentSessionIdRef.current = sid;
          freshSessionRef.current = sid; // we created it → don't resume/replay it
        }
        if (msg.container_id && msg.container_id !== "pending") {
          const cid = msg.container_id as string;
          setContainerId(cid);
          if (msg.container_name) setContainerName(msg.container_name as string);
          onContainerIdChangeRef.current?.(cid);
        }
        if (sessionReadyResolveRef.current) {
          sessionReadyResolveRef.current(sid);
          sessionReadyResolveRef.current = null;
        }
        log(`[${ts()}] Session ready`);
        break;
      }
      case "session.closed":
        addSystem("Chat ended");
        log(`[${ts()}] Session closed`);
        break;
      case "workspace.title_updated":
        onTitleUpdateRef.current?.(msg.session_id as string, msg.name as string);
        break;
      case "ask_user": {
        const input = msg.input as Record<string, unknown>;
        if (isReplay) {
          // Mirror the AskUserQuestion tool_use path: remember the
          // latest ask during replay; clear on a subsequent user_message
          // turn (= already answered). What's left at replay_done is
          // the pending question.
          const parsed = parseAskUserInput(input);
          if (parsed.length > 0) replayPendingQuestionsRef.current = parsed;
          break;
        }
        streamBufferRef.current = "";
        suppressNextAssistantRef.current = true;
        setStreaming(false);
        setMessages((prev) => [...prev, {
          id: nextId(), role: "tool_use" as const, content: "",
          tool: "AskUserQuestion", toolInput: input,
          timestamp: eventTime(),
        }]);
        break;
      }
      case "cancelled":
        setStreaming(false);
        setAgentStatus({ state: "idle" });
        streamBufferRef.current = "";
        // End the streaming segment too, or the NEXT turn's first token
        // re-targets (and overwrites) the cancelled turn's last bubble.
        streamingMsgIdRef.current = null;
        setMessages((prev) => [...prev, {
          id: nextId(), role: "system" as const, content: "Stopped by user.",
          timestamp: new Date(),
        }]);
        log(`[${ts()}] Stopped by user`);
        break;
      case "error":
        startingSessionRef.current = false;
        if (msg.code === "SESSION_NOT_FOUND") {
          setMessages([]);
          addSystem("This chat has expired. Start a new one.");
        } else if (msg.stop) {
          setMessages((prev) => [...prev, {
            id: nextId(), role: "system", content: String(msg.message), timestamp: new Date(), stopped: true,
          }]);
        } else {
          addSystem(`Error: ${msg.message}`);
        }
        setStreaming(false);
        setAgentStatus({ state: "idle" });
        streamBufferRef.current = "";
        // End the streaming segment (as "cancelled" and "done" do): a failed
        // turn that had already streamed text (e.g. the SDK's "API Error: …"
        // bubble) would otherwise stay the token target, and the NEXT turn's
        // first token would overwrite that bubble instead of starting its own.
        streamingMsgIdRef.current = null;
        suppressNextAssistantRef.current = false;
        log(`[${ts()}] ✗ Error: ${msg.message ?? msg.code ?? "unknown"}`);
        break;
    }
  }, [addSystem]);

  const connect = useCallback(() => {
    const existing = wsRef.current;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) return;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    // SaaS only — append the active org id as a query param because
    // browsers can't set custom headers on WebSocket upgrade. The
    // server-side permissive orgContext hook reads this as a
    // fallback to X-Org-Id. OSS leaves the localStorage key unset
    // → no param → no behavior change.
    // math: this page typesets LaTeX, so agents may write it.
    const query = new URLSearchParams({ math: "1" });
    try {
      const id = localStorage.getItem("vonzio_current_org_id");
      if (id) query.set("org_id", id);
    } catch {
      // No storage: no org.
    }
    const ws = new WebSocket(`${protocol}//${window.location.host}/v1/stream?${query}`);

    const clearPong = () => {
      if (pongTimeoutRef.current) {
        clearTimeout(pongTimeoutRef.current);
        pongTimeoutRef.current = null;
      }
    };
    const stopHeartbeat = () => {
      if (heartbeatTimerRef.current) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      clearPong();
    };
    // App-level ping every 25s (the server answers with {type:"pong"}). If no
    // traffic comes back within 10s the socket is a zombie — force-close so
    // onclose reconnects. Catches mobile sockets that report OPEN but are dead.
    const startHeartbeat = () => {
      stopHeartbeat();
      heartbeatTimerRef.current = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          return;
        }
        clearPong();
        pongTimeoutRef.current = setTimeout(() => {
          try { ws.close(); } catch { /* already gone */ }
        }, 10000);
      }, 25000);
    };

    ws.onopen = () => {
      reconnectDelayRef.current = 1000;
      setConnected(true);
      window.dispatchEvent(new Event(CONNECTED_EVENT));
      if (currentSessionIdRef.current) {
        ws.send(JSON.stringify({
          type: "session.resume",
          session_id: currentSessionIdRef.current,
          last_seq: 0,
        }));
      }
      startHeartbeat();
      // Flush a turn the user sent while offline (once its session is resumed).
      const pending = pendingTurnRef.current;
      if (pending && pending.session_id === currentSessionIdRef.current) {
        pendingTurnRef.current = null;
        try { ws.send(JSON.stringify(pending)); } catch { /* will retry on next open */ }
      }
    };
    ws.onmessage = (event) => {
      clearPong(); // any inbound frame proves the socket is alive
      const msg = JSON.parse(event.data as string);
      if (msg.type === "pong") return;
      handleServerMessage(msg);
    };
    ws.onclose = () => {
      setConnected(false);
      setStreaming(false);
      stopHeartbeat();
      if (shouldReconnectRef.current) {
        reconnectTimerRef.current = setTimeout(() => {
          reconnectDelayRef.current = Math.min(reconnectDelayRef.current * 2, 30000);
          connectRef.current();
        }, reconnectDelayRef.current);
      }
    };
    ws.onerror = () => {};
    wsRef.current = ws;
  }, [handleServerMessage]);
  connectRef.current = connect;

  useEffect(() => {
    shouldReconnectRef.current = true;
    connect();
    return () => {
      // Intentional teardown — stop the reconnect loop + heartbeat.
      shouldReconnectRef.current = false;
      if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
      if (heartbeatTimerRef.current) { clearInterval(heartbeatTimerRef.current); heartbeatTimerRef.current = null; }
      if (pongTimeoutRef.current) { clearTimeout(pongTimeoutRef.current); pongTimeoutRef.current = null; }
      const ws = wsRef.current;
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          // StrictMode: let the handshake finish, then close silently
          ws.onopen = () => ws.close();
          ws.onmessage = null;
          ws.onclose = null;
        }
        wsRef.current = null;
      }
    };
  }, [connect]);

  // Eager reconnect when the tab returns to the foreground or the network
  // comes back — the reconnect backoff timer is frozen while backgrounded on
  // mobile, so we don't wait it out. Also probes a still-"open" (zombie) socket.
  useEffect(() => {
    const wake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
        reconnectDelayRef.current = 1000;
        connectRef.current();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        // Might be a zombie that still reports OPEN — probe it.
        try { ws.send(JSON.stringify({ type: "ping" })); } catch { /* dead */ }
        if (pongTimeoutRef.current) clearTimeout(pongTimeoutRef.current);
        pongTimeoutRef.current = setTimeout(() => { try { ws.close(); } catch { /* gone */ } }, 8000);
      }
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
  }, []);

  // When sessionId changes (user clicked a different workspace), resume the new session
  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (sessionId === prevSessionIdRef.current) return;
    prevSessionIdRef.current = sessionId;

    // A session we just created has no history and is already represented by the
    // optimistic state we're about to add; resuming it triggers a replay that
    // wipes that state (e.g. the attached image preview the server doesn't echo).
    const isFresh = sessionId != null && sessionId === freshSessionRef.current;
    freshSessionRef.current = null;

    // Clear old state
    setStreaming(false);
    setContainerId(null);
    setContainerName(null);
    setPendingQuestions(null);
    setAgentStatus({ state: "idle" });
    streamBufferRef.current = "";
    suppressNextAssistantRef.current = false;
    if (!isFresh) setMessages([]);

    // Resume the new session on the existing WS — but not one we just created.
    if (!isFresh && sessionId && wsRef.current?.readyState === 1) {
      wsRef.current.send(JSON.stringify({
        type: "session.resume",
        session_id: sessionId,
        last_seq: 0,
      }));
    }
  }, [sessionId]);

  const send = useCallback((
    text: string,
    attachments?: Array<{ type: "image" | "document"; media_type: string; data: string; name: string }>,
    opts?: { goal_mode?: boolean; acceptance_criteria?: string[] },
    // Explicit session id for the just-created session. startSession() resolves
    // on session.ready, but currentSessionIdRef is updated by the ready handler
    // and may lag the promise resolution by a tick — so a first send that relies
    // on the ref can silently drop (the old code papered over this with a 100ms
    // setTimeout that still lost messages when setup ran long). Passing the id
    // the caller already holds removes the race entirely. Returns whether the
    // turn was actually dispatched so the caller can keep the input on failure.
    sessionIdOverride?: string,
  ): boolean => {
    const sid = sessionIdOverride ?? currentSessionIdRef.current;
    const hasContent = text.trim().length > 0 || (attachments && attachments.length > 0);
    if (!hasContent || !sid) return false;
    currentSessionIdRef.current = sid;
    setMessages((prev) => [...prev, {
      id: nextId(), role: "user", content: text, timestamp: new Date(),
      images: attachments?.filter((a) => a.type === "image").map((a) => `data:${a.media_type};base64,${a.data}`) || undefined,
      files: attachments?.map((a) => ({ name: a.name, type: a.type })) || undefined,
      acceptanceCriteria: opts?.acceptance_criteria && opts.acceptance_criteria.length > 0 ? opts.acceptance_criteria : undefined,
    }]);
    setAgentStatus({ state: "waiting" });
    setStreaming(true);
    const payload: Record<string, unknown> = {
      type: "session.turn",
      session_id: sid,
      message: text,
      ...(attachments && attachments.length > 0 && { attachments }),
      // Per-message goal-loop override (composer "Run until done" toggle).
      ...(opts?.goal_mode !== undefined && { goal_mode: opts.goal_mode }),
      ...(opts?.acceptance_criteria && opts.acceptance_criteria.length > 0 && { acceptance_criteria: opts.acceptance_criteria }),
    };
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    } else {
      // Socket down (e.g. just backgrounded) — queue the turn and reconnect now;
      // ws.onopen flushes it after the session resumes. Beats silently dropping.
      pendingTurnRef.current = payload;
      if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
      reconnectDelayRef.current = 1000;
      connectRef.current();
    }
    return true;
  }, []);

  const sendQuickReply = useCallback((text: string) => {
    if (!wsRef.current || streaming) return;
    setMessages((prev) => [...prev, { id: nextId(), role: "user", content: text, timestamp: new Date() }]);
    setAgentStatus({ state: "waiting" });
    setStreaming(true);
    if (currentSessionIdRef.current) {
      wsRef.current.send(JSON.stringify({ type: "session.turn", session_id: currentSessionIdRef.current, message: text }));
    }
  }, [streaming]);

  const cancel = useCallback(() => {
    if (!wsRef.current || !currentSessionIdRef.current) return;
    wsRef.current.send(JSON.stringify({
      type: "session.turn.cancel",
      session_id: currentSessionIdRef.current,
    }));
  }, []);

  const startSession = useCallback((overrideProfileId?: string): Promise<string> => {
    return new Promise((resolve, reject) => {
      if (!wsRef.current) {
        reject(new Error("WebSocket not connected"));
        return;
      }
      sessionReadyResolveRef.current = resolve;
      startingSessionRef.current = true;
      wsRef.current.send(JSON.stringify({
        type: "session.start",
        profile_id: overrideProfileId ?? profileId,
      }));
    });
  }, [profileId]);

  // Ask the server to get a workspace ready while the first message is being
  // written. No answer: startSession() simply finds it running.
  const prepare = useCallback((agentId: string, model: string | null, apiKeyId: string | null) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "session.prepare", profile_id: agentId, model, api_key_id: apiKeyId }));
  }, []);

  return {
    messages,
    streaming,
    connected,
    containerId,
    containerName,
    pendingQuestions,
    setPendingQuestions,
    agentStatus,
    send,
    sendQuickReply,
    cancel,
    startSession,
    prepare,
  };
}
