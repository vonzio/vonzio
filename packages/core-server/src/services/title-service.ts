/**
 * Workspace title generation — the SINGLE place the title LLM call lives.
 *
 * Both callers (the post-turn auto-title in ws/handler and the on-demand
 * POST /v1/workspaces/:id/generate-title route) go through `titleChat`,
 * which uses the workspace's ACTIVE provider (from the resolved profile) instead of a hardcoded Anthropic Haiku — so it works for Ollama /
 * OpenAI-compatible keys too, not just Anthropic.
 *
 * Provider routing is byok's (see byok-connection.ts), the same as the
 * goal-loop's server-side judge.
 */
import type { ResolvedProfile } from "@vonzio/shared";
import { resolveSmallModel } from "../lib/model-resolution.js";
import { completeText } from "./byok-connection.js";

/** A title is a tiny, fast request; bound it so a hung provider can't stall
 *  the post-turn hook or the route handler. */
const TITLE_HTTP_TIMEOUT_MS = 30_000;

/** What titling needs of the agent (see ProfileService.getResolved). */
export type TitleAgent = Pick<ResolvedProfile,
  "resolved_api_key" | "resolved_provider" | "resolved_base_url" | "resolved_account_id" | "resolved_api_key_id" | "api_key_id" | "model" | "small_model">;

/** Cheap default for Anthropic when a profile doesn't pin a model — keeps
 *  auto-titling working (it did before this was provider-aware). */
const ANTHROPIC_TITLE_MODEL = "claude-haiku-4-5-20251001";
const NO_TOPIC = "NONE";
const TITLE_SYSTEM =
  "You generate a single short chat title. Reply with ONLY the title — no preamble, no quotes, no reasoning. " +
  `If the user has only greeted, made small talk or tested the chat, there is nothing to name yet: reply ${NO_TOPIC}.`;

/** How much of the chat the model sees, the first message with a topic and the latest ones. */
const MESSAGES_SHOWN = 5;
const MESSAGE_CHARS = 300;

type Logger = {
  info: (obj: Record<string, unknown>, msg?: string) => void;
  error: (obj: Record<string, unknown>, msg?: string) => void;
};

function buildPrompt(messages: UserMessage[], response: string): string {
  return (
    "Generate a very short title (3-6 words, no quotes, no punctuation) " +
    "summarizing this conversation topic:\n\n" +
    messages.map((m) => `User: ${m.text.slice(0, MESSAGE_CHARS)}${m.files.length ? ` [files: ${m.files.join(", ").slice(0, MESSAGE_CHARS)}]` : ""}`).join("\n") +
    `\nAssistant: ${response.slice(0, MESSAGE_CHARS)}`
  );
}

const GREETING = /^(hi+|hello|hey+|yo|hola|bonjour|bonsoir|salut|coucou|hallo|ping|test(ing)?|good (morning|afternoon|evening)|how are you|how's it going|what's up|sup|ca va|ça va)( (there|again|you|claude|vonzio|everyone|all))*$/i;

/** Only a greeting or a test: says nothing about what the chat is for. */
export function isGreeting(message: string): boolean {
  const parts = message.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]/gu, "").split(/[.,;:!?\n]+/).map((p) => p.trim()).filter(Boolean);
  return parts.every((p) => GREETING.test(p));
}

/** The line the Telegram plugin puts before a reply (its quoteLine). */
const QUOTE = /^\[The user is replying to .*\](\n\n|$)/;

/** One message of the user: what they wrote, and the names of the files sent. */
export interface UserMessage { text: string; files: string[] }

/** What the user said in the chat, in order. */
export function userMessages(events: { type: string; data: Record<string, unknown> }[]): UserMessage[] {
  return events
    .filter((e) => e.type === "user_message")
    .map(({ data }) => ({
      text: ((data.text as string) ?? "").trim().replace(QUOTE, "").trim(),
      files: ((data.files as { name: string }[] | undefined) ?? []).map((f) => f.name),
    }))
    .filter((m) => m.text || m.files.length);
}

/** The chat still carries the name it started with, not one somebody chose or
 *  a title we gave it. That is the first message, whole or cut with "...", or
 *  "New session..." (Telegram). */
export function isUnnamed(name: string | null | undefined, first: UserMessage): boolean {
  const given = name?.trim();
  if (!given || given === "New session...") return true;
  if (first.text === given) return true;
  const start = given.endsWith("...") && given.slice(0, -3).trim();
  return !!start && first.text.startsWith(start);
}

/** Normalize a model's reply into a usable title (exported for tests). */
export function clean(raw: string | undefined | null): string | null {
  if (!raw) return null;
  // Reasoning/instruct models often wrap the title: take the last non-empty
  // line (the answer usually comes after any preamble), drop a leading
  // "Title:" label, strip surrounding quotes + trailing punctuation.
  // Some local models leak their control tokens (<channel|>, <|im_end|>).
  const lastLine = raw.split(/\n|<\|\w+\|?>|<\w+\|>/).map((l) => l.trim()).filter(Boolean).pop() ?? "";
  const title = lastLine
    .replace(/^title\s*[:\-]\s*/i, "")
    .replace(/^["'`]|["'`]$/g, "")
    .replace(/[.,;:?!]+$/, "")
    .trim();
  if (title && title.length > 0 && title.length <= 80) return title;
  return null;
}

/**
 * Name a chat from the user's messages and the latest reply. Asks the agent's
 * small model when it has one, else the model that answered. Returns null when
 * there is nothing to name yet, and when no model gives a usable title unless
 * `orWords`: then the words of the first message that has a topic.
 */
export async function titleChat(
  messages: UserMessage[],
  response: string,
  agent: TitleAgent | null | undefined,
  /** The model that wrote the reply. It belongs to the agent's current key. */
  lastModel: string | null | undefined,
  { orWords = false, log }: { orWords?: boolean; log?: Logger } = {},
): Promise<string | null> {
  const from = messages.findIndex((m) => m.files.length > 0 || !isGreeting(m.text));
  if (from < 0) return null;
  const topic = messages[from];
  const shown = [topic, ...messages.slice(from + 1).slice(1 - MESSAGES_SHOWN)];
  const provider = agent?.resolved_provider;
  const isAnthropic = !provider || provider === "api_key" || provider === "claude_subscription";
  // Anthropic profiles often don't pin a model (the CLI picks a default), so
  // fall back to Haiku rather than skip titling. Other providers have no safe
  // default model — skip if unset.
  const main = lastModel || agent?.model || (isAnthropic ? ANTHROPIC_TITLE_MODEL : undefined);
  const models = agent?.resolved_api_key ? [...new Set([resolveSmallModel(agent), main])].filter((m) => !!m) as string[] : [];
  for (const model of models) {
    try {
      const raw = await completeText(
        { provider, api_key: agent!.resolved_api_key, base_url: agent!.resolved_base_url, account_id: agent!.resolved_account_id },
        model,
        {
          system: TITLE_SYSTEM,
          messages: [{ role: "user", content: buildPrompt(shown, response) }],
          // Reasoning models spend tokens "thinking" before the answer; a tiny
          // budget leaves the text empty. Give room to finish, then clean() takes
          // the short title from the tail.
          maxTokens: 512,
        },
        { timeoutMs: TITLE_HTTP_TIMEOUT_MS },
      );
      const title = clean(raw);
      log?.info({ ok: !!title, rawLen: raw.length, provider, model }, "title: generated");
      if (title?.toUpperCase() === NO_TOPIC) return null;
      if (title) return title;
    } catch (err) {
      log?.error({ err, provider, model }, "title: generation failed");
    }
  }
  return orWords ? heuristicTitle(isGreeting(topic.text) ? topic.files[0] : topic.text) : null;
}

/** Deterministic fallback when no model gives a title (no key, error, etc.). */
export function heuristicTitle(prompt: string): string {
  let title = prompt.trim();
  title = title.replace(/^(can you |please |i want to |i need to |help me |let's |let me |are you )/i, "");
  if (title.length > 40) title = title.slice(0, 40).replace(/\s+\S*$/, "");
  title = title.replace(/[.,;:?!]+$/, "");
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return title || "Untitled";
}
