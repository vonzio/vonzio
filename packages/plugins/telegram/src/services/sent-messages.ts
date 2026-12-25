import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { THREAD_CLAIM_WINDOW_MS } from "@vonzio/shared";
import { telegramSentMessages as sent } from "../db/schema.js";

type Db = NodePgDatabase<Record<string, never>>;
type Kind = "answer" | "notice" | "user";
export interface TelegramChat { bot_user_id: string; chat_id: string }

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How long after its last message a chat still gets the plain messages. */
export const ACTIVE_CHAT_MS = 60 * 60 * 1000;

/** Remember which session these Telegram messages belong to. */
export async function recordSent(db: Db, chat: TelegramChat, sessionId: string, kind: Kind, messageIds: number[]): Promise<void> {
  if (!messageIds.length || !chat.bot_user_id) return;
  const sent_at = new Date().toISOString();
  await db.insert(sent)
    .values(messageIds.map((id) => ({ bot_user_id: chat.bot_user_id, chat_id: chat.chat_id, message_id: String(id), session_id: sessionId, kind, sent_at })))
    .onConflictDoNothing();
}

/** The session a message belongs to, or null when it isn't known. */
export async function sessionOfMessage(db: Db, chat: TelegramChat, messageId: number): Promise<string | null> {
  const rows = await db.select({ session_id: sent.session_id }).from(sent).where(and(
    eq(sent.bot_user_id, chat.bot_user_id),
    eq(sent.chat_id, chat.chat_id),
    eq(sent.message_id, String(messageId)),
  ));
  return rows[0]?.session_id ?? null;
}

/** The last message an agent sent to this Telegram chat, in one session or in any. */
export async function latestSent(db: Db, chat: TelegramChat, sessionId?: string): Promise<{ session_id: string; kind: string; sent_at: string } | null> {
  const rows = await db.select({ session_id: sent.session_id, kind: sent.kind, sent_at: sent.sent_at }).from(sent).where(and(
    eq(sent.bot_user_id, chat.bot_user_id),
    eq(sent.chat_id, chat.chat_id),
    inArray(sent.kind, ["answer", "notice"]),
    sessionId ? eq(sent.session_id, sessionId) : undefined,
  )).orderBy(desc(sent.sent_at)).limit(1);
  return rows[0] ?? null;
}

/** The user turned down this session's notices: only a reply to one goes there now. */
export async function keepChat(db: Db, chat: TelegramChat, sessionId: string): Promise<void> {
  await db.update(sent).set({ kind: "answer" }).where(and(
    eq(sent.bot_user_id, chat.bot_user_id),
    eq(sent.chat_id, chat.chat_id),
    eq(sent.session_id, sessionId),
    eq(sent.kind, "notice"),
  ));
}

export async function forgetOldMessages(db: Db): Promise<void> {
  await db.delete(sent).where(lt(sent.sent_at, new Date(Date.now() - KEEP_MS).toISOString()));
}

/**
 * The session an agent's notice moves a plain message to, or null to stay in
 * the active one.
 *
 * The notice must be the last thing the agents said here, and recent. It
 * doesn't take over a conversation the user is having: the active session
 * keeps its messages for an hour after its last one.
 */
export function noticeToAnswer(
  active: { session_id: string; last_active_at: string } | null,
  latest: { session_id: string; kind: string; sent_at: string } | null,
  now = Date.now(),
): string | null {
  if (latest?.kind !== "notice" || now - Date.parse(latest.sent_at) > THREAD_CLAIM_WINDOW_MS) return null;
  if (!active) return latest.session_id;
  if (active.session_id === latest.session_id || active.last_active_at > latest.sent_at) return null;
  return now - Date.parse(active.last_active_at) > ACTIVE_CHAT_MS ? latest.session_id : null;
}

const MAX_QUOTE = 600;

/** The message a reply quotes, for the agent to read before the reply. */
export function quoteLine(msg: {
  quote?: { text: string };
  reply_to_message?: { text?: string; caption?: string; from?: { is_bot?: boolean } };
}): string | null {
  const original = msg.reply_to_message;
  // `quote` is the part the user picked, when they picked one.
  const text = (msg.quote?.text ?? original?.text ?? original?.caption ?? "").replace(/\s+/g, " ").trim();
  if (!original || !text) return null;
  const whose = original.from?.is_bot ? "your message" : "their own message";
  return `[The user is replying to ${whose}: "${text.length > MAX_QUOTE ? text.slice(0, MAX_QUOTE) + "…" : text}"]`;
}
