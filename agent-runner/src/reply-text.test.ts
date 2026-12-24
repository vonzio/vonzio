import { describe, it, expect, beforeEach } from "vitest";
import { ReplyText } from "./reply-text.js";

describe("ReplyText", () => {
  let out: string[];
  let reply: ReplyText;
  beforeEach(() => {
    out = [];
    reply = new ReplyText((t) => out.push(t));
  });
  const stream = (...pieces: string[]) => {
    reply.blockStart();
    pieces.forEach((p) => reply.delta(p));
  };

  it("sends streamed text once", () => {
    reply.messageStart();
    stream("Hello ", "world");
    reply.finished("Hello world");
    expect(out).toEqual(["Hello ", "world"]);
  });

  it("sends text that was never streamed", () => {
    reply.finished("Hello");
    expect(out).toEqual(["Hello"]);
  });

  it("keeps several blocks apart, even with the same text", () => {
    reply.messageStart();
    stream("ok"); reply.finished("ok");
    stream("ok"); reply.finished("ok");
    reply.messageStart();
    stream("ok"); reply.finished("ok");
    expect(out).toEqual(["ok", "ok", "ok"]);
  });

  it("matches blocks whose finished copies arrive together", () => {
    reply.messageStart();
    stream("one"); stream("two");
    reply.finished("one"); reply.finished("two");
    expect(out).toEqual(["one", "two"]);
  });

  it("sends only the missing end when a broken stream is replaced by the whole reply", () => {
    reply.messageStart();
    stream("Hello ", "wor");
    reply.finished("Hello world!");
    expect(out.join("")).toBe("Hello world!");
  });

  it("sends only the missing end when the retry streams the same text", () => {
    reply.messageStart();
    stream("Hello ", "wor");
    reply.messageStart();
    stream("Hel", "lo w", "orld", "!");
    reply.finished("Hello world!");
    expect(out.join("")).toBe("Hello world!");
  });

  it("survives a second break before the retry catches up", () => {
    reply.messageStart(); stream("Hello wor");
    reply.messageStart(); stream("Hel");
    reply.messageStart(); stream("Hello world!");
    reply.finished("Hello world!");
    expect(out.join("")).toBe("Hello world!");
  });

  it("starts a new paragraph when the retry says something else", () => {
    reply.messageStart(); stream("Hello wor");
    reply.messageStart(); stream("Hi", " there");
    reply.finished("Hi there");
    expect(out.join("")).toBe("Hello wor\n\nHi there");
  });

  it("ignores blank blocks the finished message leaves out", () => {
    reply.messageStart(); stream("\n"); stream("Hello");
    reply.finished("Hello");
    reply.messageStart(); stream("Next");
    reply.finished("Next");
    expect(out).toEqual(["\n", "Hello", "Next"]);
  });

  it("does not compare later messages with a broken one", () => {
    reply.messageStart(); stream("Let me");
    reply.messageStart(); reply.settled(); // the retry was a tool call only
    reply.messageStart(); stream("Let me", " see");
    reply.finished("Let me see");
    expect(out).toEqual(["Let me", "Let me", " see"]);
  });
});
