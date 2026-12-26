import { describe, expect, it } from "vitest";
import { answerMessage, nextOpen, parseAskUserInput } from "./questions.js";

const ask = (n: number) => parseAskUserInput({ questions: ["Which style?", "Which colour?", "Which font?"].slice(0, n).map((question) => ({ question, options: [{ label: "A" }] })) });

describe("answerMessage", () => {
  it("is just the answer to a single question", () => {
    expect(answerMessage(ask(1), ["Modern"])).toBe("Modern");
  });

  it("names each question when there are several", () => {
    expect(answerMessage(ask(2), ["Modern", "skip"])).toBe("Which style?\nModern\n\nWhich colour?\nskip");
  });
});

describe("nextOpen", () => {
  it("moves to the next open question, back to a passed one, then ends", () => {
    expect(nextOpen(["a", undefined, undefined], 0)).toBe(1);
    expect(nextOpen([undefined, "b", "c"], 2)).toBe(0);
    expect(nextOpen(["a", "b", "c"], 1)).toBeNull();
  });
});

describe("parseAskUserInput", () => {
  it("reads the flat format of older chats", () => {
    expect(parseAskUserInput({ question: "Q?", options: '["A","B"]' })).toEqual([{ question: "Q?", header: "Question 1", options: ["A", "B"], multiSelect: false }]);
  });
});
