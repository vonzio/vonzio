import { expect, it } from "vitest";
import { TelegramService } from "./telegram-service.js";

it("keeps the bot's token out of the error of a failed call", async () => {
  const token = `42:${"x".repeat(35)}`;
  const telegram = new TelegramService({
    fetch: async (url: string) => { throw new Error(`DNS resolution failed: ${url}`); },
  } as never);
  for (const run of [() => telegram.getMe(token), () => telegram.downloadFile(token, "a.png")]) {
    const err = await run().catch((e: Error) => e) as Error;
    expect(err.message).toMatch(/^DNS resolution failed: .*<token>/);
    expect(`${err.stack}${String(err.cause)}`).not.toContain(token);
  }
});
