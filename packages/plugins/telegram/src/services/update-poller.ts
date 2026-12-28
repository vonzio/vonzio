import type { PluginLogger } from "@vonzio/plugin-api";
import type { TelegramService } from "./telegram-service.js";

/**
 * Fetches the messages of the bots connected here, for an install Telegram
 * can't reach: a webhook needs a public https address, this needs none. Each
 * message is handed to the webhook's own route, so both ways do the same.
 */

export type UpdatesMode = "auto" | "webhook" | "polling";

/** Telegram takes no webhook on plain http, nor on a machine's own name. */
export function usesPolling(mode: UpdatesMode, publicUrl: string): boolean {
  if (mode !== "auto") return mode === "polling";
  const { protocol, hostname } = new URL(publicUrl);
  return protocol !== "https:" || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local");
}

export interface PolledBot { botId: string; token: string; secret: string }

/** Gives an update to the webhook route; its HTTP status. */
export type Deliver = (bot: PolledBot, update: unknown) => Promise<number>;

const WAIT_SECONDS = 25;
const MAX_BACKOFF_MS = 60_000;

export class UpdatePoller {
  private running = new Map<string, { stopped: boolean }>();

  constructor(
    private telegram: TelegramService,
    private deliver: Deliver,
    private log: PluginLogger,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => { setTimeout(done, ms).unref?.(); }),
  ) {}

  /** Takes over a bot from wherever its messages went. Throws if Telegram doesn't answer. */
  async takeOver(token: string): Promise<void> {
    await this.telegram.deleteWebhook(token);
  }

  /**
   * `known`: the bot was connected before this start. Should it have a webhook
   * by now, it is served from elsewhere, as when this is a copy of another
   * install, and is left alone.
   */
  start(bot: PolledBot, known = false): void {
    this.stop(bot.botId);
    const run = { stopped: false };
    this.running.set(bot.botId, run);
    void this.loop(bot, run, known);
  }

  stop(botId: string): void {
    const run = this.running.get(botId);
    if (run) run.stopped = true;
    this.running.delete(botId);
  }

  stopAll(): void {
    for (const botId of [...this.running.keys()]) this.stop(botId);
  }

  /** Ends this run only: the bot may have been connected again meanwhile. */
  private end(bot: PolledBot, run: { stopped: boolean }): void {
    if (!run.stopped) this.stop(bot.botId);
  }

  private async loop(bot: PolledBot, run: { stopped: boolean }, checkWebhook: boolean): Promise<void> {
    let offset: number | undefined;
    let failures = 0;
    this.log.info({ botId: bot.botId }, "telegram: fetching messages");
    while (!run.stopped) {
      try {
        if (checkWebhook) {
          if (await this.telegram.getWebhookUrl(bot.token)) {
            this.log.warn({ botId: bot.botId }, "telegram: this bot sends its messages to another address; connect it again to use it here");
            this.end(bot, run);
            return;
          }
          checkWebhook = false;
          if (run.stopped) return;
        }
        const updates = await this.telegram.getUpdates(bot.token, offset, WAIT_SECONDS);
        if (updates.length === 0) failures = 0;
        for (const update of updates) {
          if (run.stopped) return;
          const status = await this.deliver(bot, update);
          // Refused before it was read, as when the database is away: again later.
          if (status >= 500) throw new Error(`a message could not be handed over (${status})`);
          // Asking for the next one is what tells Telegram this one is done.
          offset = update.update_id + 1;
          failures = 0;
          if (status === 404) { this.end(bot, run); return; }
          if (status >= 400) this.log.warn({ botId: bot.botId, status }, "telegram: a fetched message was refused");
        }
      } catch (err) {
        if (run.stopped) return;
        const message = err instanceof Error ? err.message : String(err);
        if (/\b(?:Unauthorized|Not Found)\b/.test(message)) {
          this.log.warn({ botId: bot.botId }, "telegram: the bot's token no longer works; connect it again");
          this.end(bot, run);
          return;
        }
        // "Conflict": the same bot is read by another install, or by our own
        // last request when it was just connected again, which ends by itself.
        const first = /\bConflict\b/.test(message) ? 5000 : 1000;
        const wait = Math.min(first * 2 ** failures, MAX_BACKOFF_MS);
        failures++;
        this.log.warn({ botId: bot.botId, err: message, wait }, "telegram: fetching messages failed");
        await this.sleep(wait);
      }
    }
  }
}
