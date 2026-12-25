import { stripTelegramHtml } from "./telegram-service.js";

const MAX_WAIT_S = 30;

/** Seconds Telegram asks us to wait, from "Too Many Requests: retry after 7". */
export function retryAfter(err: unknown): number | null {
  const m = /retry after (\d+)/i.exec(err instanceof Error ? err.message : String(err));
  return m ? Number(m[1]) : null;
}

/**
 * Put a block's finished text into its streaming message. Waits once when
 * Telegram limits the rate, and falls back to plain text when it rejects the
 * HTML. Returns false when the message still shows the unfinished preview, so
 * the caller can send the text as a new message instead.
 */
export async function editFinal(
  edit: (text: string, opts?: { parse_mode: "HTML" }) => Promise<unknown>,
  html: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  const attempt = async (run: () => Promise<unknown>): Promise<boolean> => {
    for (let waited = false; ; waited = true) {
      try {
        await run();
        return true;
      } catch (err) {
        // The message already reads exactly like this.
        if (/message is not modified/i.test(String(err))) return true;
        const wait = retryAfter(err);
        if (wait === null || waited || wait > MAX_WAIT_S) return false;
        await sleep(wait * 1000);
      }
    }
  };
  return (await attempt(() => edit(html, { parse_mode: "HTML" }))) || (await attempt(() => edit(stripTelegramHtml(html))));
}
