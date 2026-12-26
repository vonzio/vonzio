import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { createDB, type DB } from "./index.js";
import { runMigrations } from "./migrations.js";

// Real-DB tests of the migrations that change saved tool lists (39, 41); see plugins/storage.test.ts for the `user` stub.
const EVERY_TOOL = [
  "Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "Bash", "WebFetch", "WebSearch", "Agent", "Skill", "ToolSearch",
  "EnterPlanMode", "ExitPlanMode", "TodoWrite", "AskUserQuestion", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate",
  "TaskOutput", "TaskStop", "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "Mcp",
  "ListMcpResources", "ReadMcpResource", "Config", "Monitor", "LSP", "SendUserMessage",
];

let handle: DB;

beforeAll(async () => {
  handle = createDB(process.env.TEST_DATABASE_URL ?? "postgres://vonzio:vonzio_dev@localhost:5432/vonzio_test");
  await handle.db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await handle.db.execute(sql`CREATE SCHEMA public`);
  await handle.db.execute(sql`CREATE TABLE "user" (id TEXT PRIMARY KEY)`);
  await runMigrations(handle);
  await handle.db.execute(sql`DELETE FROM _migrations WHERE version >= 39`);
});
afterAll(async () => {
  await handle.close();
});

async function addAgent(id: string, tools: string[], caps: string[]) {
  await handle.db.execute(sql`INSERT INTO profiles (id, name, slug, default_tools, platform_capabilities, created_at)
    VALUES (${id}, ${id}, ${id}, ${JSON.stringify(tools)}::jsonb, ${JSON.stringify(caps)}::jsonb, '2026-01-01')`);
}

describe("migration 39", () => {
  it("lightens agents without touching a chosen list or a scheduled agent's platform tools", async () => {
    await addAgent("all", [...EVERY_TOOL].reverse(), ["preview_access"]);
    await addAgent("chosen", ["Read", "CronCreate"], []);
    await addAgent("all-plus-custom", [...EVERY_TOOL, "my_tool"], []);
    await addAgent("scheduled", [], ["preview_access"]);
    await handle.db.execute(sql`INSERT INTO playbooks (id, user_id, profile_id, name, prompt, schedule, chain_config, created_at, updated_at)
      VALUES ('pb', 'u', 'scheduled', 'daily', 'p', '0 8 * * *', '{}'::jsonb, '2026-01-01', '2026-01-01')`);

    await runMigrations(handle);

    const rows = await handle.db.execute<{ id: string; default_tools: string[]; platform_capabilities: string[] }>(
      sql`SELECT id, default_tools, platform_capabilities FROM profiles`,
    );
    const by = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
    expect(by.all.default_tools).toEqual([]);
    expect(by.all.platform_capabilities).toEqual(["preview_access"]);
    expect(by.chosen.default_tools).toEqual(["Read", "CronCreate"]);
    expect(by.chosen.platform_capabilities).toEqual([]);
    // Migration 41 then takes out the six tools the SDK no longer has.
    expect(by["all-plus-custom"].default_tools).toHaveLength(EVERY_TOOL.length + 1 - 6);
    expect(by.scheduled.platform_capabilities).toEqual(["preview_access", "platform_tools"]);
  });
});

describe("migration 41", () => {
  it("fixes names and drops dead tools, but never empties a list", async () => {
    await handle.db.execute(sql`DELETE FROM _migrations WHERE version >= 41`);
    await addAgent("mixed", ["Read", "TodoWrite", "ListMcpResources", "mcp__crm__find", "LSP"], []);
    await addAgent("only-dead", ["LSP", "SendUserMessage"], []);
    await addAgent("dead-and-mcp", ["LSP", "mcp__crm__find"], []);
    await addAgent("renamed-only", ["ReadMcpResource", "Config"], []);
    await addAgent("fine", ["Read", "Bash"], []);
    await handle.db.execute(sql`INSERT INTO subagents (id, user_id, name, description, prompt, tools, created_at, updated_at)
      VALUES ('s1', 'u', 's1', 'd', 'p', '["Read","TaskOutput"]'::jsonb, '2026-01-01', '2026-01-01'), ('s2', 'u', 's2', 'd', 'p', NULL, '2026-01-01', '2026-01-01')`);

    await runMigrations(handle);

    const rows = await handle.db.execute<{ id: string; tools: string[] | null }>(
      sql`SELECT id, default_tools AS tools FROM profiles UNION ALL SELECT id, tools FROM subagents`,
    );
    const by = Object.fromEntries(rows.rows.map((r) => [r.id, r.tools]));
    expect(by.mixed).toEqual(["Read", "ListMcpResourcesTool", "mcp__crm__find"]);
    expect(by["only-dead"]).toEqual(["LSP", "SendUserMessage"]);
    expect(by["dead-and-mcp"]).toEqual(["LSP", "mcp__crm__find"]);
    expect(by["renamed-only"]).toEqual(["ReadMcpResourceTool"]);
    expect(by.fine).toEqual(["Read", "Bash"]);
    expect(by.s1).toEqual(["Read"]);
    expect(by.s2).toBeNull();
  });
});
