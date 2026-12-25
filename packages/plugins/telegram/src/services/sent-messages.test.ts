import { describe, expect, it } from "vitest";
import { noticeToAnswer, quoteLine } from "./sent-messages.js";

const now = Date.parse("2026-12-25T12:00:00.000Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const notice = (minutes: number) => ({ session_id: "sender", kind: "notice", sent_at: ago(minutes) });
const active = (minutes: number) => ({ session_id: "active", last_active_at: ago(minutes) });

describe("noticeToAnswer", () => {
  it("continues the sender when no chat is active", () => {
    expect(noticeToAnswer(null, notice(5), now)).toBe("sender");
  });
  it("continues the sender when the active chat went quiet long ago", () => {
    expect(noticeToAnswer(active(60 * 24 * 80), notice(1), now)).toBe("sender");
  });
  it("leaves a conversation under way alone", () => {
    expect(noticeToAnswer(active(10), notice(1), now)).toBeNull();
  });
  it("stays when the user has written since the notice", () => {
    expect(noticeToAnswer(active(90), notice(120), now)).toBeNull();
  });
  it("ignores an old notice, an ordinary answer, and no message at all", () => {
    expect(noticeToAnswer(null, notice(25 * 60), now)).toBeNull();
    expect(noticeToAnswer(null, { ...notice(1), kind: "answer" }, now)).toBeNull();
    expect(noticeToAnswer(active(90), null, now)).toBeNull();
  });
});

describe("quoteLine", () => {
  const bot = { is_bot: true };
  it("says whose words they are", () => {
    expect(quoteLine({ reply_to_message: { text: "Disk\nfull", from: bot } })).toBe('[The user is replying to your message: "Disk full"]');
    expect(quoteLine({ reply_to_message: { caption: "Look", from: {} } })).toBe('[The user is replying to their own message: "Look"]');
  });
  it("prefers the part the user picked, and clips long text", () => {
    expect(quoteLine({ quote: { text: "full" }, reply_to_message: { text: "Disk full", from: bot } })).toContain('"full"');
    expect(quoteLine({ reply_to_message: { text: "x".repeat(2000), from: bot } })!.length).toBeLessThan(700);
  });
  it("is null without a quote", () => {
    expect(quoteLine({})).toBeNull();
    expect(quoteLine({ reply_to_message: {} })).toBeNull();
  });
});
