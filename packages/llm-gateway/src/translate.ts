/**
 * Anthropic Messages request → byok `ChatRequest`.
 *
 * What the SDK sends that byok has no field for is dropped, deliberately:
 * thinking blocks (byok keeps a provider's own reasoning in `providerState`,
 * which a stateless gateway cannot carry), `cache_control`, `metadata`,
 * `stop_sequences`, `temperature`, and a forced `tool_choice` (byok always
 * lets the model choose). None of these change what an agent turn can do.
 */
import type { ChatRequest } from "@amenophis1er/byok/core";
import { spellOutLoadedTools } from "./loaded-tools.js";

type Block = Record<string, unknown> & { type?: string };
type Message = { role?: string; content?: string | Block[] };

export interface AnthropicRequest {
  model?: string;
  system?: string | Block[];
  messages?: Message[];
  tools?: Array<Record<string, unknown>>;
  tool_choice?: { type?: string; name?: string; disable_parallel_tool_use?: boolean };
  max_tokens?: number;
  stream?: boolean;
}

type UserPart = Extract<ChatRequest["messages"][number], { role: "user" }>["content"] extends infer C
  ? C extends Array<infer P> ? P : never
  : never;
type ToolMessage = Extract<ChatRequest["messages"][number], { role: "tool" }>;
type AssistantMessage = Extract<ChatRequest["messages"][number], { role: "assistant" }>;
type ToolCall = NonNullable<AssistantMessage["toolCalls"]>[number];

/** Flatten an Anthropic `system` field (string | block[]) into one string. */
export function systemToText(system: AnthropicRequest["system"]): string {
  if (!system) return "";
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .filter((b) => b && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("\n\n");
  }
  return "";
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg"]);

/** Anthropic content blocks (text/image/document) → byok user parts. */
function userParts(blocks: Block[]): UserPart[] {
  const parts: UserPart[] = [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === "text" && typeof b.text === "string") {
      parts.push({ type: "text", text: b.text });
    } else if (b.type === "image") {
      const src = (b.source ?? {}) as { type?: string; media_type?: string; data?: string; url?: string };
      if (src.type === "base64" && src.data && IMAGE_TYPES.has(src.media_type ?? "")) {
        parts.push({ type: "image", mediaType: src.media_type as "image/png" | "image/jpeg", data: src.data });
      } else if (src.type === "base64" && src.data) {
        parts.push({ type: "text", text: `[You can't see this image: ${src.media_type ?? "its format"} is not supported here. Convert it to PNG and open that, or tell the user; don't guess what it shows.]` });
      } else if (src.url) {
        parts.push({ type: "text", text: `[image: ${src.url}]` });
      }
    } else if (b.type === "document") {
      const src = (b.source ?? {}) as { type?: string; media_type?: string; data?: string };
      if (src.type === "base64" && src.media_type === "application/pdf" && src.data) {
        parts.push({ type: "document", mediaType: "application/pdf", data: src.data, ...(typeof b.title === "string" ? { name: b.title } : {}) });
      } else {
        parts.push({ type: "text", text: "[document omitted: unsupported type]" });
      }
    }
  }
  return parts;
}

/** A user content array as byok wants it: a plain string when it is only text. */
function userContent(blocks: Block[]): string | UserPart[] {
  const parts = userParts(blocks);
  if (parts.every((p) => p.type === "text")) return parts.map((p) => (p as { text: string }).text).join("");
  return parts;
}

/** Anthropic tool_result `content` → byok tool message content. */
function toolResultContent(content: unknown): string | UserPart[] {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return userContent(content as Block[]);
  return "";
}

const isReminder = (b: Block | undefined) => b?.type === "text" && typeof b.text === "string" && b.text.startsWith("<system-reminder>");

/** The SDK puts its notes about the environment in a system message after the
 *  user's own, and more of them in front of the user's words. Providers read
 *  the former as said by the user, and a prompt cache stops at the first new
 *  word: put before it, they are reused in every chat. All of them go in one
 *  message that ends before the user's words, as model servers can go back to
 *  where a message ended, but rarely to a point inside one. Notes after tool
 *  results stay, as those must follow the call they answer. */
function notesFirst(messages: Message[]): Message[] {
  const out: Message[] = [];
  let user = -1;
  const moveReminders = () => {
    const words = out[user];
    if (user < 0 || !Array.isArray(words?.content)) return;
    const blocks = words.content;
    const first = blocks.findIndex((b) => !isReminder(b));
    if (first < 1) return;
    const reminders = blocks.slice(0, first);
    out[user] = { ...words, content: blocks.slice(first) };
    const notes = out[user - 1];
    if (notes?.role !== "system") {
      out.splice(user, 0, { role: "user", content: reminders });
      return;
    }
    const text = typeof notes.content === "string" ? [{ type: "text", text: notes.content }] : (notes.content ?? []);
    out[user - 1] = { ...notes, content: [...text, { type: "text", text: "\n\n" }, ...reminders] };
  };
  for (const m of messages) {
    if (!m) continue;
    if (m.role === "system" && user >= 0) {
      out.splice(user++, 0, m);
      continue;
    }
    moveReminders();
    const toolResults = Array.isArray(m.content) && m.content.some((b) => b?.type === "tool_result");
    user = m.role === "user" && !toolResults ? out.length : -1;
    out.push(m);
  }
  moveReminders();
  return out;
}

const UNSEEN = "[There is an image here that you can't see: this model takes text only. Tell the user if it matters; don't guess what it shows.]";

export function hasImages(messages: ChatRequest["messages"]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image"));
}

/** For models that refuse a request with pictures in it. */
export function withoutImages(messages: ChatRequest["messages"]): ChatRequest["messages"] {
  return messages.map((m) => {
    if (!Array.isArray(m.content) || !hasImages([m])) return m;
    const parts = m.content.map((p): UserPart => (p.type === "image" ? { type: "text", text: UNSEEN } : p));
    const content = parts.every((p) => p.type === "text") ? parts.map((p) => (p as { text: string }).text).join("\n") : parts;
    return { ...m, content } as typeof m;
  });
}

/** For model servers that refuse two user messages in a row. */
export function joinUserMessages(messages: ChatRequest["messages"]): ChatRequest["messages"] {
  const out: ChatRequest["messages"] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (m.role !== "user" || last?.role !== "user") {
      out.push(m);
    } else if (typeof last.content === "string" && typeof m.content === "string") {
      out[out.length - 1] = { ...last, content: `${last.content}\n\n${m.content}` };
    } else {
      const parts = (c: string | UserPart[]) => (typeof c === "string" ? [{ type: "text", text: c } as UserPart] : c);
      out[out.length - 1] = { ...last, content: [...parts(last.content), ...parts(m.content)] };
    }
  }
  return out;
}

/** Full Anthropic Messages request body → byok ChatRequest (model excluded). */
export function anthropicToChatRequest(body: AnthropicRequest): Omit<ChatRequest, "model"> {
  spellOutLoadedTools(body);
  const messages: ChatRequest["messages"] = [];
  // tool_result blocks name only the tool_use id; byok's tool message also
  // carries the tool's name, so remember it from the assistant turn.
  const toolNames = new Map<string, string>();

  for (const m of notesFirst(body.messages ?? [])) {
    const content = m.content;
    if (m.role === "assistant") {
      const blocks = typeof content === "string" ? [{ type: "text", text: content } as Block] : (content ?? []);
      const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text as string).join("");
      const toolCalls: ToolCall[] = blocks
        .filter((b) => b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string")
        .map((b) => {
          toolNames.set(b.id as string, b.name as string);
          const input = b.input;
          return { id: b.id as string, name: b.name as string, args: (input && typeof input === "object" ? input : {}) as Record<string, unknown> };
        });
      const assistant: AssistantMessage = { role: "assistant" };
      if (text) assistant.content = text;
      if (toolCalls.length > 0) assistant.toolCalls = toolCalls;
      if (text || toolCalls.length > 0) messages.push(assistant);
      continue;
    }
    // user turn: tool results first (providers require them right after the
    // assistant's calls), then the user's own text/images.
    if (typeof content === "string") {
      if (content) messages.push({ role: "user", content });
      continue;
    }
    if (!Array.isArray(content)) continue;
    const results = content.filter((b) => b?.type === "tool_result");
    for (const r of results) {
      const id = String(r.tool_use_id ?? "");
      const tool: ToolMessage = {
        role: "tool",
        toolCallId: id,
        name: toolNames.get(id) ?? "tool",
        content: toolResultContent(r.content),
        ...(r.is_error === true ? { isError: true } : {}),
      };
      messages.push(tool);
    }
    const rest = content.filter((b) => b && b.type !== "tool_result");
    const user = userContent(rest);
    if (typeof user === "string" ? user : user.length > 0) messages.push({ role: "user", content: user });
  }

  const tools = (body.tools ?? [])
    // skip Anthropic server-tool shapes that have no function analogue
    .filter((t) => t && typeof t.name === "string" && (t.input_schema || t.parameters))
    .map((t) => ({
      name: t.name as string,
      description: typeof t.description === "string" ? t.description : "",
      inputSchema: (t.input_schema ?? t.parameters ?? { type: "object", properties: {} }) as object,
    }));

  const req: Omit<ChatRequest, "model"> = {
    system: systemToText(body.system),
    messages,
    // Anthropic allows parallel calls unless the request disables them.
    parallelToolCalls: body.tool_choice?.disable_parallel_tool_use !== true,
  };
  if (tools.length > 0) req.tools = tools;
  if (typeof body.max_tokens === "number") req.maxTokens = body.max_tokens;
  return req;
}
