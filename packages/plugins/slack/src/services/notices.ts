import { and, eq, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { slackNotices as notices } from "../db/schema.js";

type Db = NodePgDatabase<Record<string, never>>;
export interface SlackMessageRef { teamId: string; channel: string; ts: string }

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Remember which session sent this notification. */
export async function recordNotice(db: Db, message: SlackMessageRef, sessionId: string, userId: string): Promise<void> {
  await db.insert(notices).values({
    slack_team_id: message.teamId,
    slack_channel_id: message.channel,
    message_ts: message.ts,
    session_id: sessionId,
    user_id: userId,
    sent_at: new Date().toISOString(),
  }).onConflictDoNothing();
  await db.delete(notices).where(lt(notices.sent_at, new Date(Date.now() - KEEP_MS).toISOString()));
}

/** The session that sent this notification to this user, or null. */
export async function sessionOfNotice(db: Db, message: SlackMessageRef, userId: string): Promise<string | null> {
  const rows = await db.select({ session_id: notices.session_id }).from(notices).where(and(
    eq(notices.slack_team_id, message.teamId),
    eq(notices.slack_channel_id, message.channel),
    eq(notices.message_ts, message.ts),
    eq(notices.user_id, userId),
  ));
  return rows[0]?.session_id ?? null;
}
