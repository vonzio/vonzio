export type ReplayReason = "model-switch" | "restarted";

/**
 * Must this message carry the conversation so far, because the agent can't
 * resume it by itself?
 *
 * `resumeId` is the agent's own id of the conversation. The server only keeps
 * it in memory, so after a server restart a chat that has run before has none.
 */
export function replayReason(chat: {
  lastRunModel?: string | null;
  model?: string | null;
  resumeId?: string;
  flagged?: boolean;
}): ReplayReason | null {
  if (chat.flagged) return "restarted";
  if (!chat.lastRunModel) return null; // never ran: nothing to remember
  if (chat.model && chat.model !== chat.lastRunModel) return "model-switch";
  return chat.resumeId ? null : "restarted";
}

/** The message being answered is already logged: don't give it twice. */
export function withoutCurrentMessage(transcript: string, prompt: string): string {
  const last = `[User]: ${prompt}`;
  if (transcript === last) return "";
  return transcript.endsWith(`\n${last}`) ? transcript.slice(0, -last.length - 1) : transcript;
}
