import type { ChatMessage } from "../components/ChatCore.js";
import { parseAskUserInput } from "./questions.js";

/**
 * A question the agent asked is shown above the message box until it is
 * answered. From then on it is part of the conversation: without it, the
 * answer ("Blue") would stand there on its own.
 */
export function withAnsweredQuestions(messages: ChatMessage[]): ChatMessage[] {
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  let shown = "";
  return messages.flatMap((m, i) => {
    if (m.role === "user") shown = "";
    if (m.role !== "tool_use" || m.tool !== "AskUserQuestion" || i > lastUser) return [m];
    const questions = parseAskUserInput(m.toolInput);
    // The answer to several questions names each of them.
    const question = questions.length === 1 ? questions[0].question : undefined;
    // The live chat hears of each question twice.
    if (!question || question === shown) return [];
    shown = question;
    return [{ id: m.id, role: "assistant" as const, content: question, timestamp: m.timestamp }];
  });
}
