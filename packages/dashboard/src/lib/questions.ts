/** A question the agent asks with AskUserQuestion. */
export interface Question {
  question: string;
  /** Two or three words, the name of its tab. */
  header: string;
  options: string[];
  /** Several options may be picked. */
  multiSelect: boolean;
}

/** Handles both the questions[] format and the flat one of older chats. */
export function parseAskUserInput(input?: Record<string, unknown>): Question[] {
  if (!input) return [];
  if (Array.isArray(input.questions)) {
    return (input.questions as Array<Record<string, unknown>>).filter((q) => typeof q?.question === "string").map((q, i) => ({
      question: q.question as string,
      header: (q.header as string) || `Question ${i + 1}`,
      options: Array.isArray(q.options) ? (q.options as Array<{ label?: string }>).map((o) => o.label ?? "").filter(Boolean) : [],
      multiSelect: q.multiSelect === true,
    }));
  }
  // Flat: { question: "...", options: "[\"A\", \"B\"]" }
  if (typeof input.question === "string") {
    let options: string[] = [];
    try {
      options = typeof input.options === "string" ? JSON.parse(input.options) : (input.options as string[] ?? []);
    } catch { /* ignore */ }
    return [{ question: input.question, header: "Question 1", options, multiSelect: false }];
  }
  return [];
}

/** The user's message: the bare answer to one question, or each question with
 *  its answer when there were several. */
export function answerMessage(questions: Question[], answers: string[]): string {
  if (questions.length === 1) return answers[0];
  return questions.map((q, i) => `${q.question}\n${answers[i]}`).join("\n\n");
}

/** The question to show after answering `current`: the next one still open,
 *  going round to those passed over. Null once all are answered. */
export function nextOpen(answers: Array<string | undefined>, current: number): number | null {
  for (let step = 1; step <= answers.length; step++) {
    const i = (current + step) % answers.length;
    if (answers[i] === undefined) return i;
  }
  return null;
}
