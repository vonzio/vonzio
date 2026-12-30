import { sql, type SQL } from "drizzle-orm";
import { schema, type DrizzleDB } from "../db/index.js";

/**
 * Erase the text of a deleted chat's tasks. The rows and their usage stay. In
 * one statement: a turn that is ending may write its own at the same time.
 */
export async function eraseTaskText(db: DrizzleDB, which: SQL): Promise<void> {
  await db.update(schema.tasks).set({
    prompt: "",
    error: null,
    claude_md: null,
    workspace: null,
    output_schema: null,
    result: sql`(${schema.tasks.result} - 'structured_output') || '{"text": "", "tool_calls": []}'::jsonb`,
  }).where(which);
}
