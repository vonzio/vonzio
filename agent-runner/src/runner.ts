import { READ_PAGE_TOOL, WEB_SERVER, webServer } from "./page-reader.js";
import { webSearchAvailable } from "./web-search.js";
import type { TaskPayload } from "./types.js";
import { askingOptions, isAsking, isPlanDraft } from "./ask-user.js";
import { emit } from "./emit.js";
import { readableCopy, withImages, type ContentBlock } from "./images.js";
import { ReplyText } from "./reply-text.js";
import { buildMcpServers } from "./tool-loader.js";

/** Everything the SDK needs to start this agent, apart from the message. */
export async function buildOptions(payload: TaskPayload): Promise<Record<string, unknown>> {
  // Build MCP servers config from tool files and MCP server definitions
  const mcpServers = await buildMcpServers(payload.tool_files, payload.mcp_servers);

  // Only the tools this agent needs go to the model: every definition is read
  // again on each new conversation, which on a slow model is most of the wait.
  const tools = payload.tools ? [...payload.tools] : undefined;
  if (tools && payload.agents && Object.keys(payload.agents).length > 0 && !tools.includes("Agent")) tools.push("Agent");
  if (tools && payload.has_skills && !tools.includes("Skill")) tools.push("Skill");
  const disallowedTools = [...(payload.disallowed_tools ?? [])];
  if ((!tools || tools.includes("WebSearch")) && !(await webSearchAvailable())) disallowedTools.push("WebSearch");

  // Our page reader stands in for WebFetch wherever an agent may use it.
  const readsPages = (!tools || tools.includes("WebFetch")) && !disallowedTools.includes("WebFetch");
  if (!disallowedTools.includes("WebFetch")) disallowedTools.push("WebFetch");
  const withPageReader = (names: string[]) => names.map((t) => (t === "WebFetch" ? READ_PAGE_TOOL : t));

  const asking = askingOptions();
  const options: Record<string, unknown> = {
    allowedTools: payload.allowed_tools && withPageReader(payload.allowed_tools),
    ...(tools ? { tools: tools.filter((t) => t !== "WebFetch") } : {}),
    ...(disallowedTools.length ? { disallowedTools } : {}),
    maxTurns: payload.max_turns ?? 200,
    // Containers are sandboxed in Docker — bypass interactive permission prompts
    permissionMode: "bypassPermissions",
    canUseTool: asking.canUseTool,
    // Send text as the model writes it; without this it only arrives once the
    // whole message is finished, which on a slow model looks like a hang.
    includePartialMessages: true,
    // Hooks to capture tool results, and to show questions and plans
    hooks: {
      // Guard image reads on models that can't accept image input. Without this
      // a non-vision model hard-fails the whole turn ("does not support image
      // input") the moment Read returns an image. Deny with a helpful reason so
      // the agent keeps going and extracts what it needs another way.
      ...(payload.supports_images === false ? {
        PreToolUse: [asking.preToolUse, {
          hooks: [async (input: Record<string, unknown>) => {
            if (input.tool_name !== "Read") return {};
            const path = (input.tool_input as { file_path?: string } | undefined)?.file_path ?? "";
            if (!/\.(png|jpe?g|gif|webp|hei[cf]|avif|bmp|tiff?|svg)$/i.test(path)) return {};
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason:
                  "This model can't view images, so reading an image file would fail the turn. " +
                  "Don't Read image files — describe or use them via another route (e.g. the tool " +
                  "that produced them, OCR, or by inspecting page DOM/text instead of a screenshot).",
              },
            };
          }],
        }],
      } : {
        // Read hands pictures over as they are, and not every provider takes
        // every format: open a converted copy instead.
        PreToolUse: [asking.preToolUse, {
          matcher: "Read",
          hooks: [async (input: Record<string, unknown>) => {
            const toolInput = input.tool_input as { file_path?: string } | undefined;
            const copy = toolInput?.file_path ? await readableCopy(toolInput.file_path) : null;
            if (!copy) return {};
            return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...toolInput, file_path: copy } } };
          }],
        }],
      }),
      PostToolUse: [{
        hooks: [async (input: Record<string, unknown>) => {
          const toolName = shownName(input.tool_name as string);
          const id = input.tool_use_id as string | undefined;
          const toolInput = input.tool_input;
          if (isPlanDraft(toolName, toolInput)) return {};
          const toolResponse = input.tool_response;

          // Emit tool_use with input (captures MCP tool args that aren't in the stream)
          if (toolInput != null && typeof toolInput === "object" && Object.keys(toolInput as object).length > 0) {
            emit({ type: "tool_use", id, tool: toolName, input: toolInput as Record<string, unknown> });
          }

          let output: string;
          if (typeof toolResponse === "string") {
            output = toolResponse;
          } else if (Array.isArray(toolResponse)) {
            // MCP CallToolResult: [{type: "text", text: "..."}] — extract text content
            const texts = toolResponse
              .filter((b: Record<string, unknown>) => b.type === "text" && b.text)
              .map((b: Record<string, unknown>) => b.text as string);
            if (texts.length > 0) {
              // If the extracted text is valid JSON, pretty-print it
              output = texts.map((t) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; } }).join("\n");
            } else {
              try { output = JSON.stringify(toolResponse, null, 2); } catch { output = String(toolResponse); }
            }
          } else {
            try { output = JSON.stringify(toolResponse, null, 2); } catch { output = String(toolResponse); }
          }
          // Truncate very long outputs (e.g. full HTML pages)
          if (output.length > 4000) {
            output = output.slice(0, 4000) + `\n... (truncated, ${output.length} total chars)`;
          }
          emit({ type: "tool_result", id, tool: toolName, output });
          return {};
        }],
      }],
    },
  };

  if (payload.system_prompt) {
    options.systemPrompt = {
      type: "preset",
      preset: "claude_code",
      append: payload.system_prompt,
    };
  }

  if (payload.max_budget_usd) {
    options.maxBudgetUsd = payload.max_budget_usd;
  }

  if (payload.model) {
    options.model = payload.model;
  }

  if (payload.effort) {
    options.effort = payload.effort;
  }

  // Force adaptive thinking. The SDK (0.2.x) defaults to
  // `thinking: { type: 'enabled', budgetTokens: N }` when effort is
  // set, which Opus 4.7 rejects with:
  //   "thinking.type.enabled is not supported for this model.
  //    Use thinking.type.adaptive and output_config.effort"
  // Setting it explicitly here makes the SDK forward our config
  // instead of computing its own.
  options.thinking = { type: "adaptive" };

  if (payload.session_id && payload.resume) {
    options.resume = payload.session_id;
  }

  if (payload.output_schema) {
    options.outputFormat = {
      type: "json_schema",
      schema: payload.output_schema,
    };
  }

  if (mcpServers || readsPages) {
    options.mcpServers = { ...mcpServers, ...(readsPages ? { [WEB_SERVER]: await webServer() } : {}) };
  }

  if (payload.agents && Object.keys(payload.agents).length > 0) {
    options.agents = Object.fromEntries(Object.entries(payload.agents).map(([name, a]) =>
      [name, a.tools ? { ...a, tools: withPageReader(a.tools) } : a]));
    // Ensure Agent tool is allowed when subagents are configured
    if (Array.isArray(options.allowedTools) && !options.allowedTools.includes("Agent")) {
      options.allowedTools = [...options.allowedTools, "Agent"];
    }
  }

  // Load project settings (CLAUDE.md, hooks from /workspace/.claude/) AND user
  // settings (~/.claude/) so personal-scope skills mounted at
  // ~/.claude/skills/<name>/ are discovered — that's the conventional path
  // real-world skills reference (~/.claude/skills/<name>/scripts/...).
  options.settingSources = ["user", "project"];

  if (payload.has_skills) {
    // Ensure Skill tool is allowed when skills are configured
    if (Array.isArray(options.allowedTools) && !options.allowedTools.includes("Skill")) {
      options.allowedTools = [...options.allowedTools, "Skill"];
    }
  }

  return options;
}

export async function runTask(payload: TaskPayload): Promise<void> {
  // Dynamic import to allow mocking in tests
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const options = await buildOptions(payload);

  // The prompt names the attached files; the pictures among them come along.
  const content = await withImages(payload.prompt, payload.images);
  const prompt = typeof content === "string" ? content : single(content);

  // Aborted when the provider rejects the credential: the SDK would otherwise
  // retry a 401/403 for minutes before giving up with the same error.
  const abortController = new AbortController();
  options.abortController = abortController;

  const q = query({
    prompt,
    options,
  });

  const turn = new TurnReader();
  try {
    for await (const message of q) {
      if (!turn.read(message as Record<string, unknown>)) {
        abortController.abort();
        break;
      }
    }
  } catch (err) {
    turn.failed(err);
  }
}

async function* single(content: ContentBlock[]) {
  yield { type: "user" as const, message: { role: "user" as const, content }, parent_tool_use_id: null };
}

/** Turns the SDK's messages for one user message into runner messages. */
const ACTIVITY_EVERY_MS = 30_000;

export class TurnReader {
  // The SDK reports a failed API call twice: as a synthetic assistant message
  // carrying the error text, then as an error result (and finally a thrown
  // "… returned an error result: <text>"). Hold the assistant copy back and
  // report the failure once, as an error.
  private heldErrorText: string | null = null;
  private errorEmitted = false;
  private activityShownAt = Date.now();
  private toolNames = new Map<string, string>();
  private reply = new ReplyText((text, partial) => emit({ type: "token", text, ...(partial ? { partial } : {}) }));

  /** @param priorCostUsd what the process had already spent: the SDK reports a
   *  running total, and each turn must only report its own share. */
  constructor(private priorCostUsd = 0) {}

  get hasFailed(): boolean {
    return this.errorEmitted;
  }

  private emitError(error: string): void {
    if (this.errorEmitted) return;
    this.errorEmitted = true;
    emit({ type: "error", error: stripSdkErrorPrefix(error) });
  }

  /** The SDK threw. Nothing more to say if the failure was already reported
   *  (an error result, or the abort after a rejected key). */
  failed(err: unknown): void {
    this.emitError(err instanceof Error ? err.message : String(err));
  }

  /** Handle one SDK message. False: the key was rejected, stop here. */
  read(message: Record<string, unknown>): boolean {
    this.showActivity(message);
    if (message.type === "system" && (message as Record<string, unknown>).subtype === "api_retry") {
      // A rejected key won't start working on a retry — fail the turn now.
      const status = (message as Record<string, unknown>).error_status;
      if (status === 401 || status === 403) {
        this.emitError(`API Error: ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}`);
        return false;
      }
    } else if (message.type === "system" && (message as Record<string, unknown>).subtype === "init") {
      emit({
        type: "init",
        session_id: (message as Record<string, unknown>).session_id as string,
      });
    } else if (message.type === "assistant") {
      // New SDK: full assistant message with content blocks.
      const m = message as Record<string, unknown>;
      const msg = m.message as Record<string, unknown> | undefined;
      if (m.error && m.error !== "max_output_tokens") {
        // The SDK's synthetic error message — reported once, via the result.
        this.heldErrorText = textOf(msg) || this.heldErrorText;
      } else if (msg?.content && Array.isArray(msg.content)) {
        const blocks = msg.content as Array<Record<string, unknown>>;
        // Emit the turn's narration (text) BEFORE its tool calls. Within one
        // assistant turn the model speaks then acts, but some providers/gateways
        // (e.g. OpenAI-compatible → Anthropic translation) order the tool_use
        // block ahead of the text in the content array — which would render the
        // tool call above the explanation. Two passes keep text-before-tools.
        for (const block of blocks) {
          if (block.type !== "text" || !block.text) continue;
          // A subagent's text is never streamed, so it has nothing to match.
          if (m.parent_tool_use_id) emit({ type: "token", text: block.text as string });
          else this.reply.finished(block.text as string);
        }
        for (const block of blocks) {
          if (block.type === "tool_use") {
            if (!m.parent_tool_use_id) this.reply.settled();
            // Shown by ask-user.ts, if the SDK accepts the call.
            if (isAsking(block.name as string) || isPlanDraft(block.name as string, block.input)) continue;
            this.toolNames.set(block.id as string, shownName(block.name as string));
            emit({
              type: "tool_use",
              id: block.id as string | undefined,
              tool: shownName(block.name as string),
              input: (block.input as Record<string, unknown>) ?? {},
            });
          }
        }
      }
    } else if (message.type === "user") {
      // PostToolUse reports the calls that worked. One that failed or was
      // refused only shows up here, in what goes back to the model.
      const content = (message.message as { content?: unknown } | undefined)?.content;
      for (const block of Array.isArray(content) ? content as Array<Record<string, unknown>> : []) {
        const tool = block.type === "tool_result" && block.is_error === true && this.toolNames.get(block.tool_use_id as string);
        if (!tool) continue;
        const output = typeof block.content === "string" ? block.content : textOf({ content: block.content });
        emit({ type: "tool_result", id: block.tool_use_id as string, tool, output: output.slice(0, 4000), is_error: true });
      }
    } else if (message.type === "stream_event") {
      const m = message as Record<string, unknown>;
      const event = m.event as Record<string, unknown> | undefined;
      // A subagent's text is not part of the reply.
      if (!event || m.parent_tool_use_id) return true;

      // Only text is streamed. Tool calls come from the finished assistant
      // message, with their full input.
      if (event.type === "message_start") {
        this.reply.messageStart();
      } else if (event.type === "content_block_start") {
        this.reply.blockStart();
      } else if (event.type === "content_block_delta") {
        const delta = event.delta as { type?: string; text?: string } | undefined;
        if (delta?.type === "text_delta" && delta.text) this.reply.delta(delta.text);
      }
    } else if (message.type === "result") {
      const m = message as Record<string, unknown>;
      if (m.subtype === "success" && m.is_error) {
        // A failed API call: keep usage/session, report the text as the error.
        emit({
          type: "result",
          session_id: m.session_id as string,
          result: {
            text: "",
            input_tokens: ((m.usage as Record<string, number>)?.input_tokens) ?? 0,
            output_tokens: ((m.usage as Record<string, number>)?.output_tokens) ?? 0,
            cost_usd: this.costOf(m),
            turns: (m.num_turns as number) ?? 0,
          },
        });
        this.emitError((m.result as string) || this.heldErrorText || "The model call failed");
      } else if (m.subtype === "success") {
        // An error message the result didn't flag: show it as before.
        if (this.heldErrorText) emit({ type: "token", text: this.heldErrorText });
        emit({
          type: "result",
          session_id: m.session_id as string,
          result: {
            text: m.result as string,
            input_tokens: ((m.usage as Record<string, number>)?.input_tokens) ?? 0,
            output_tokens: ((m.usage as Record<string, number>)?.output_tokens) ?? 0,
            cost_usd: this.costOf(m),
            turns: (m.num_turns as number) ?? 0,
          },
        });
      } else {
        // Non-success subtypes (error_max_turns, error_during_execution, etc.)
        // still carry session_id and usage — emit both error and result so
        // the session remains resumable.
        emit({
          type: "result",
          session_id: m.session_id as string,
          result: {
            text: "",
            input_tokens: ((m.usage as Record<string, number>)?.input_tokens) ?? 0,
            output_tokens: ((m.usage as Record<string, number>)?.output_tokens) ?? 0,
            cost_usd: this.costOf(m),
            turns: (m.num_turns as number) ?? 0,
          },
        });
        this.emitError(`Agent failed: ${m.subtype}`);
      }
    }
    return true;
  }

  /** Thinking, a long answer being written or a subagent at work can go without
   *  any other message for long: tell the server the turn is not stuck. A
   *  command that merely still runs, or a retry, is no sign of that. */
  private showActivity(message: Record<string, unknown>): void {
    if (message.type === "tool_progress" || message.subtype === "api_retry") return;
    if (Date.now() - this.activityShownAt < ACTIVITY_EVERY_MS) return;
    this.activityShownAt = Date.now();
    emit({ type: "activity" });
  }

  private costOf(m: Record<string, unknown>): number {
    const total = (m.total_cost_usd as number) ?? 0;
    return Math.max(0, total - this.priorCostUsd);
  }
}

/** The page reader goes by the name of the tool it replaces, which every chat
 *  surface already knows how to show. */
function shownName(tool: string): string {
  return tool === READ_PAGE_TOOL ? "WebFetch" : tool;
}

/** Text of an assistant message's text blocks. */
function textOf(msg: Record<string, unknown> | undefined): string {
  const content = msg?.content;
  if (!Array.isArray(content)) return "";
  return (content as Array<Record<string, unknown>>)
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("");
}

// The SDK's internal wrapper around a failed result's text.
const SDK_RESULT_PREFIX = /^\s*(?:Error:\s*)?Claude Code returned an error result:\s*/i;

/** The failure text without the SDK's internal "… returned an error result:" prefix. */
export function stripSdkErrorPrefix(text: string): string {
  return text.replace(SDK_RESULT_PREFIX, "").trim() || text;
}
