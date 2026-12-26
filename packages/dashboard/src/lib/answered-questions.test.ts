import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../components/ChatCore.js";
import { withAnsweredQuestions } from "./answered-questions.js";

const at = new Date(0);
const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content, timestamp: at });
const ask = (id: string, question: string): ChatMessage =>
  ({ id, role: "tool_use", content: "", tool: "AskUserQuestion", toolInput: { questions: [{ question }] }, timestamp: at });
const shown = (messages: ChatMessage[]) => withAnsweredQuestions(messages).map((m) => m.role === "tool_use" ? "(open)" : m.content);

describe("withAnsweredQuestions", () => {
  it("keeps an answered question in the conversation, once", () => {
    expect(shown([user("1", "hi"), ask("2", "Which colour?"), ask("3", "Which colour?"), user("4", "Blue")]))
      .toEqual(["hi", "Which colour?", "Blue"]);
  });

  it("leaves the open question to the message box", () => {
    expect(shown([user("1", "hi"), ask("2", "Which colour?")])).toEqual(["hi", "(open)"]);
  });
});
