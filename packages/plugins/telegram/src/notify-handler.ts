// Real notify handler for kind "telegram". Moved here from
// packages/core-server/src/services/notification-service.ts as part
// of the 3C inversion. Implements:
//  - resolve recipient (integration id) -> Telegram bot + chat config
//  - format markdown -> Telegram MarkdownV2
//  - split into <=4000 char chunks
//  - send via Bot API, with plain-text fallback if MarkdownV2 parsing
//    fails server-side
//  - attach thread-claim inline keyboard to the LAST chunk only when
//    metadata.threadClaim is set, and persist a
//    telegram_playbook_threads row so callback queries can resolve
//    message_id -> sessionId
//
// Persists the thread-claim row through the plugin-owned drizzle
// schema (`telegram_playbook_threads`). Same physical table core's
// `telegram-events.ts` reads on the callback_query side -- both
// pgTable definitions point at it during the 3D.1c-to-3D.1d window.
//
// The handler contract is `NotificationHandler` from @vonzio/plugin-api:
//   (NotificationRequest) -> Promise<NotificationResult>.

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { encodeThreadClaim, encodeThreadDismiss } from "@vonzio/shared";
import type { NotificationHandler, PluginContext } from "@vonzio/plugin-api";
import type { TelegramConfig } from "./types.js";
import type { PlatformBotService } from "./services/platform-bot-service.js";
import {
  TelegramService,
  toTelegramHtml,
  chunkMarkdown,
  stripTelegramHtml,
} from "./services/telegram-service.js";
import { telegramPlaybookThreads } from "./db/schema.js";
import { recordSent } from "./services/sent-messages.js";

interface TelegramNotifyMetadata {
  userId?: string;
  /** The session whose agent sends this, when one does. */
  sessionId?: string;
  threadClaim?: { sessionId: string; label?: string };
}

/**
 * Build a NotificationHandler bound to the plugin's services + context.
 * Called from init().
 */
export function buildTelegramNotifyHandler(
  ctx: PluginContext,
  platformBotService: PlatformBotService,
): NotificationHandler {
  const telegramService = new TelegramService(ctx.http);

  return async function notifyTelegram(req) {
    const meta = (req.metadata ?? {}) as TelegramNotifyMetadata;
    const integrationId = req.recipient;

    // Look up the user's Telegram integration (decrypted) via core's
    // adapter. Plugin doesn't touch the user_integrations table
    // directly -- core owns it.
    const integration = await ctx.core.integrations.get(integrationId, { decrypt: true });
    if (!integration) {
      return {
        ok: false,
        error: `Telegram integration ${integrationId} not found`,
        retryable: false,
      };
    }
    if (meta.userId && integration.user_id !== meta.userId) {
      return {
        ok: false,
        error: `Telegram integration ${integrationId} does not belong to user`,
        retryable: false,
      };
    }
    if (integration.type !== "telegram") {
      return {
        ok: false,
        error: `Integration ${integrationId} is not telegram`,
        retryable: false,
      };
    }

    const config = integration.config as unknown as TelegramConfig;
    // Platform-owned rows persist an empty bot_token (env is the source
    // of truth) — same splice as the inbound webhook path. Without this,
    // notifications to platform-bot-paired users send with "" and fail.
    const botToken = config.is_platform_owned
      ? platformBotService.getToken()
      : config.bot_token;
    if (!botToken) {
      return {
        ok: false,
        error: config.is_platform_owned
          ? "platform bot token unavailable"
          : "Telegram bot token missing",
        retryable: Boolean(config.is_platform_owned),
      };
    }
    if (!config.owner_tg_user_id) {
      return {
        ok: false,
        error: "Telegram bot not linked yet. Send /link <code> in Telegram first.",
        retryable: false,
      };
    }

    const chunks = chunkMarkdown(req.text, 3800).map((c) => toTelegramHtml(c));

    // Attach the thread-claim keyboard to the LAST chunk only -- earlier
    // chunks are just continuations of the same logical message; we
    // want one set of buttons at the bottom.
    const threadClaim = meta.threadClaim;
    const lastIdx = chunks.length - 1;
    let lastSentMessageId: number | null = null;
    const sentIds: number[] = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const isLast = i === lastIdx;
      const replyMarkup =
        isLast && threadClaim
          ? {
              inline_keyboard: [
                [
                  { text: "📎 Reply here", callback_data: encodeThreadClaim(threadClaim.sessionId) },
                  { text: "💬 Keep my chat", callback_data: encodeThreadDismiss(threadClaim.sessionId) },
                ],
              ],
            }
          : undefined;

      try {
        const sent = await telegramService.sendMessage(botToken, {
          chat_id: config.owner_tg_user_id,
          text: chunk,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        sentIds.push(sent.message_id);
        if (isLast) lastSentMessageId = sent.message_id;
      } catch (mvErr) {
        // HTML parse rejection from the API -- retry as plain text after
        // stripping tags. Surfaces a failure result if even that fails.
        try {
          const sent = await telegramService.sendMessage(botToken, {
            chat_id: config.owner_tg_user_id,
            text: stripTelegramHtml(chunk),
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          });
          sentIds.push(sent.message_id);
          if (isLast) lastSentMessageId = sent.message_id;
        } catch (plainErr) {
          ctx.log.warn(
            { mvErr: String(mvErr), plainErr: String(plainErr) },
            "Telegram send failed (both HTML and plain text)",
          );
          return {
            ok: false,
            error: plainErr instanceof Error ? plainErr.message : String(plainErr),
            // Telegram API failures are usually rate-limit or temporary
            // server issues -- worth a retry from the caller's side.
            retryable: true,
          };
        }
      }
    }

    // So that answering this message continues the chat that sent it.
    if (meta.sessionId && config.bot_user_id) {
      await recordSent(
        ctx.core.db as NodePgDatabase<Record<string, never>>,
        { bot_user_id: config.bot_user_id, chat_id: String(config.owner_tg_user_id) },
        meta.sessionId, "notice", sentIds,
      ).catch((err) => ctx.log.warn({ err: String(err), sessionId: meta.sessionId }, "Telegram message not recorded"));
    }

    // Persist the thread-claim row tied to the last chunk's message_id
    // so the callback_query handler (in telegram-events.ts, still in
    // core for now) can resolve which session this message belongs to.
    if (threadClaim && lastSentMessageId !== null) {
      if (!config.bot_user_id) {
        // Required for the PK lookup in telegram-events. Skip rather
        // than writing empty-string keys that won't match anything.
        ctx.log.warn(
          { sessionId: threadClaim.sessionId },
          "Skipping telegram_playbook_threads insert -- bot_user_id missing in config",
        );
      } else {
        try {
          const db = ctx.core.db as NodePgDatabase<Record<string, never>>;
          await db.insert(telegramPlaybookThreads).values({
            bot_user_id: config.bot_user_id,
            chat_id: String(config.owner_tg_user_id),
            message_id: String(lastSentMessageId),
            session_id: threadClaim.sessionId,
            label: threadClaim.label ?? null,
            sent_at: new Date().toISOString(),
          });
        } catch (err) {
          // The message itself went out; the thread-claim row not
          // existing just means replies fall back to existing
          // telegram_active_sessions routing (same behavior as before
          // feature #18). Don't fail the notification over this.
          ctx.log.warn(
            { err: err instanceof Error ? err.message : String(err), sessionId: threadClaim.sessionId },
            "Failed to persist telegram_playbook_threads row",
          );
        }
      }
    }

    return { ok: true };
  };
}
