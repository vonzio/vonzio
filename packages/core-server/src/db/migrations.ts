import { sql } from "drizzle-orm";
import type { DB } from "./index.js";
import { slugify, resolveCollision } from "../services/slug.js";
import { decryptLegacy, encrypt } from "../auth/crypto.js";

interface Migration {
  version: number;
  description: string;
  up: (handle: DB) => Promise<void>;
}

/**
 * All migrations in order. Each runs exactly once.
 * Migration 0 = full Postgres schema (fresh start after SQLite→Postgres migration).
 *
 * Rules:
 * - Never modify an existing migration
 * - Always add new migrations at the end with incrementing version
 */
const migrations: Migration[] = [
  {
    version: 0,
    description: "Full Postgres schema: tasks, workspaces, api_keys, api_key_users, profiles, api_tokens, task_logs, tool_files, skills, subagents, git_providers, invites, user_integrations, slack_thread_mappings, metrics",
    async up(handle) {
      // -- tasks --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        prompt TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        session_id TEXT,
        allowed_tools JSONB,
        output_schema JSONB,
        workspace JSONB,
        claude_md TEXT,
        egress_domains JSONB,
        priority TEXT NOT NULL DEFAULT 'normal',
        max_turns INTEGER,
        max_budget_usd DOUBLE PRECISION,
        model TEXT,
        effort TEXT,
        timeout_seconds INTEGER,
        retry JSONB,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        cancelled_at TEXT,
        attempt INTEGER NOT NULL DEFAULT 1,
        result JSONB,
        error TEXT
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_profile_status_idx ON tasks(profile_id, status)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_session_id_idx ON tasks(session_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_created_at_idx ON tasks(created_at)`);

      // -- workspaces --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS workspaces (
        session_id TEXT PRIMARY KEY,
        container_id TEXT,
        user_id TEXT,
        profile_id TEXT NOT NULL,
        workspace_config JSONB,
        ws_connection_id TEXT,
        name TEXT,
        pinned BOOLEAN NOT NULL DEFAULT false,
        starred BOOLEAN NOT NULL DEFAULT false,
        tags JSONB NOT NULL DEFAULT '[]',
        archived BOOLEAN NOT NULL DEFAULT false,
        last_opened_at TEXT,
        persistent BOOLEAN NOT NULL DEFAULT false,
        volume_id TEXT,
        volume_expires_at TEXT,
        status TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS sessions_status_idx ON workspaces(status)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS sessions_profile_id_idx ON workspaces(profile_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON workspaces(expires_at)`);

      // -- api_keys --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        encrypted_api_key TEXT,
        encrypted_auth_token TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      )`);

      // -- api_key_users (junction table) --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS api_key_users (
        api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        PRIMARY KEY (api_key_id, user_id)
      )`);

      // -- profiles --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'api_key',
        api_key_id TEXT,
        default_tools JSONB NOT NULL DEFAULT '[]',
        default_egress_domains JSONB NOT NULL DEFAULT '[]',
        claude_md TEXT,
        git_provider_id TEXT,
        git_provider_ids JSONB NOT NULL DEFAULT '[]',
        mcp_servers JSONB NOT NULL DEFAULT '[]',
        agent_ids JSONB NOT NULL DEFAULT '[]',
        skill_ids JSONB NOT NULL DEFAULT '[]',
        model TEXT,
        effort TEXT,
        container_image TEXT,
        container_registry JSONB,
        setup_commands JSONB NOT NULL DEFAULT '[]',
        persistent_sessions BOOLEAN NOT NULL DEFAULT true,
        concurrency_limit INTEGER NOT NULL DEFAULT 5,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      )`);

      // -- api_tokens --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        user_id TEXT,
        allowed_profile_ids JSONB NOT NULL,
        rate_limit_rpm INTEGER NOT NULL DEFAULT 60,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS api_tokens_key_hash_idx ON api_tokens(key_hash)`);

      // -- task_logs --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS task_logs (
        id SERIAL PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id),
        timestamp TEXT NOT NULL,
        level TEXT NOT NULL,
        message TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS task_logs_task_id_idx ON task_logs(task_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS task_logs_timestamp_idx ON task_logs(timestamp)`);

      // -- tool_files --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS tool_files (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        file_name TEXT NOT NULL,
        source TEXT NOT NULL,
        code TEXT,
        input_schema TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);

      // -- skills --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);

      // -- git_providers --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS git_providers (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        auth_method TEXT NOT NULL DEFAULT 'pat',
        encrypted_token TEXT NOT NULL,
        user_name TEXT,
        user_email TEXT,
        created_at TEXT NOT NULL
      )`);

      // -- subagents --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS subagents (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        prompt TEXT NOT NULL,
        tools JSONB,
        model TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);

      // -- invites --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        token_hash TEXT NOT NULL,
        invited_by TEXT NOT NULL,
        api_key_ids JSONB NOT NULL DEFAULT '[]',
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )`);

      // -- user_integrations --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS user_integrations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        encrypted_config TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT true,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);

      // -- slack_thread_mappings --
      // The slack plugin owns the authoritative schema as of Phase
      // 3E.2 (packages/plugins/slack/src/db/schema.ts) and creates
      // the table via its own idempotent migration. This block stays
      // for fresh installs that DON'T load @vonzio/plugin-slack --
      // without it, core's notification-service can't dispatch
      // (the table doesn't exist) and the slack-related schema in
      // user_integrations rows has no destination. Both creation
      // paths use IF NOT EXISTS so they compose safely on dual-load
      // setups.
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS slack_thread_mappings (
        id SERIAL PRIMARY KEY,
        slack_team_id TEXT NOT NULL,
        slack_channel_id TEXT NOT NULL,
        slack_thread_ts TEXT NOT NULL,
        session_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS slack_thread_lookup_idx ON slack_thread_mappings(slack_team_id, slack_channel_id, slack_thread_ts)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS slack_thread_session_idx ON slack_thread_mappings(session_id)`);

      // -- metrics --
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS metrics (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        value DOUBLE PRECISION NOT NULL,
        labels JSONB,
        timestamp TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS metrics_name_timestamp_idx ON metrics(name, timestamp)`);
    },
  },
  {
    version: 1,
    description: "Add public_preview column to workspaces",
    up: async (handle: DB) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS public_preview BOOLEAN NOT NULL DEFAULT false`);
    },
  },
  {
    version: 2,
    description: "Add memories table with pg_trgm indexes, add memory_enabled to profiles",
    up: async (handle: DB) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        profile_id TEXT,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        body TEXT NOT NULL,
        importance INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_accessed_at TEXT
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_user_id_idx ON memories(user_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_user_profile_idx ON memories(user_id, profile_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_user_type_idx ON memories(user_id, type)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_updated_at_idx ON memories(updated_at)`);

      await handle.db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_name_trgm_idx ON memories USING GIN (name gin_trgm_ops)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_description_trgm_idx ON memories USING GIN (description gin_trgm_ops)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS memories_body_trgm_idx ON memories USING GIN (body gin_trgm_ops)`);

      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS memory_enabled BOOLEAN NOT NULL DEFAULT true`);
    },
  },
  {
    version: 3,
    description: "Add user_secrets table for encrypted per-user environment variables",
    up: async (handle: DB) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS user_secrets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        encrypted_value TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, name)
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS user_secrets_user_id_idx ON user_secrets(user_id)`);
    },
  },
  {
    version: 4,
    description: "Add playbooks and playbook_runs tables for autonomous agent tasks",
    up: async (handle: DB) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        prompt TEXT NOT NULL,
        schedule TEXT NOT NULL,
        chain_config JSONB NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT false,
        last_run_at TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS playbooks_user_id_idx ON playbooks(user_id)`);

      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS playbook_runs (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        chain_count INTEGER NOT NULL DEFAULT 0,
        total_turns INTEGER NOT NULL DEFAULT 0,
        total_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
        task_ids JSONB NOT NULL DEFAULT '[]',
        result_summary TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS playbook_runs_playbook_id_idx ON playbook_runs(playbook_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS playbook_runs_user_id_idx ON playbook_runs(user_id)`);
    },
  },
  {
    version: 5,
    description: "Add activity_log column to playbook_runs for full agent work capture",
    up: async (handle: DB) => {
      await handle.db.execute(sql`ALTER TABLE playbook_runs ADD COLUMN IF NOT EXISTS activity_log JSONB`);
    },
  },
  {
    version: 6,
    description: "Phase 2: notifications, guardrails, decision engine, advanced scheduling",
    up: async (handle: DB) => {
      // Playbooks: notification settings
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS notify_on TEXT NOT NULL DEFAULT 'none'`);
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS notification_channels JSONB NOT NULL DEFAULT '[]'`);
      // Playbooks: trigger types
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS trigger_type TEXT NOT NULL DEFAULT 'cron'`);
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS interval_seconds INTEGER`);
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS webhook_token TEXT`);
      // Playbooks: decision engine
      await handle.db.execute(sql`ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS success_criteria JSONB`);
      // Playbook runs: decision result
      await handle.db.execute(sql`ALTER TABLE playbook_runs ADD COLUMN IF NOT EXISTS decision_result TEXT`);
    },
  },
  {
    version: 7,
    description: "Add notification_log table and is_default column to user_integrations",
    up: async (handle: DB) => {
      await handle.db.execute(sql`ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false`);

      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS notification_log (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        message TEXT NOT NULL,
        urgency TEXT NOT NULL DEFAULT 'normal',
        source TEXT NOT NULL,
        task_id TEXT,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS notification_log_user_id_idx ON notification_log(user_id)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS notification_log_created_at_idx ON notification_log(created_at)`);
    },
  },
  {
    version: 8,
    description: "Add max_turns and auto-continue fields to profiles",
    up: async (handle: DB) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS max_turns INTEGER`);
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS auto_continue BOOLEAN NOT NULL DEFAULT false`);
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS max_continuations INTEGER NOT NULL DEFAULT 5`);
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS continuation_budget_usd DOUBLE PRECISION`);
    },
  },
  {
    version: 9,
    description: "Add feature_flags to user table (Ollama access gating)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS feature_flags TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    version: 10,
    description: "Add slug to profiles with per-user uniqueness (enables @slug routing from Slack)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS slug TEXT`);

      // Seed the collision map with already-populated slugs so a retry after
      // a partial-failure run can't re-issue an existing slug.
      const existing = await handle.db.execute<{ user_id: string | null; slug: string }>(
        sql`SELECT user_id, slug FROM profiles WHERE slug IS NOT NULL`,
      );
      const takenByUser = new Map<string, Set<string>>();
      for (const row of existing.rows as Array<{ user_id: string | null; slug: string }>) {
        const scope = row.user_id ?? "__shared__";
        const taken = takenByUser.get(scope) ?? new Set<string>();
        taken.add(row.slug);
        takenByUser.set(scope, taken);
      }

      // Backfill remaining NULL slugs from name, resolving per-user collisions
      const rows = await handle.db.execute<{ id: string; user_id: string | null; name: string }>(
        sql`SELECT id, user_id, name FROM profiles WHERE slug IS NULL ORDER BY user_id, created_at`,
      );
      for (const row of rows.rows as Array<{ id: string; user_id: string | null; name: string }>) {
        const scope = row.user_id ?? "__shared__";
        const taken = takenByUser.get(scope) ?? new Set<string>();
        const slug = resolveCollision(slugify(row.name), taken);
        taken.add(slug);
        takenByUser.set(scope, taken);
        await handle.db.execute(sql`UPDATE profiles SET slug = ${slug} WHERE id = ${row.id}`);
      }

      await handle.db.execute(sql`ALTER TABLE profiles ALTER COLUMN slug SET NOT NULL`);
      await handle.db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS profiles_user_slug_unique ON profiles(user_id, slug)`);
    },
  },
  {
    version: 11,
    description: "Add events table for beta observability (signup/login/feature usage tracking)",
    up: async (handle) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS events (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT,
        session_id TEXT,
        event TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('server', 'client')),
        properties JSONB,
        ip TEXT,
        user_agent TEXT,
        created_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS events_user_created_idx ON events (user_id, created_at DESC)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS events_event_created_idx ON events (event, created_at DESC)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS events_properties_gin ON events USING GIN (properties)`);
    },
  },
  {
    version: 12,
    description: "Add model_override column to workspaces (per-workspace model override)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS model_override TEXT`);
    },
  },
  {
    version: 13,
    description: "Add last_run_model column to workspaces (cross-model context replay trigger)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS last_run_model TEXT`);
    },
  },
  // version 14: previously created telegram_active_sessions +
  // telegram_sessions. Moved to @vonzio/plugin-telegram in Phase
  // 3D.1d.1; the plugin's idempotent 0001 migration is now the sole
  // creator. Existing installs already have the version-14 row in
  // `_migrations` so the runner skips it on next boot; the deleted
  // migration's absence doesn't matter. (Migrations array is
  // version-keyed, not array-index-keyed -- gaps are fine.)
  {
    version: 15,
    description: "Add indexed external_id column to user_integrations for O(1) provider lookups (replaces O(N) decrypt scan)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS external_id TEXT`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS user_integrations_type_ext_idx ON user_integrations(type, external_id)`);
      // Existing rows are backfilled lazily by IntegrationService on first
      // update, or via the fallback decrypt-scan path in webhook lookups —
      // can't decrypt inside a migration since the encryption key lives in env.
    },
  },
  {
    version: 16,
    description: "Add scope + profile_ids columns to user_secrets for per-agent secret scoping (feature #17)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE user_secrets ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'all'`);
      await handle.db.execute(sql`ALTER TABLE user_secrets ADD COLUMN IF NOT EXISTS profile_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
    },
  },
  {
    version: 17,
    description: "Add termination_reason column to playbook_runs (why the run ended — agent_done / agent_finished_in_limit / budget_cap / chain_limit / null for failures)",
    up: async (handle) => {
      // Nullable: existing rows pre-fix didn't track this; new code writes
      // it on every run. No backfill needed — historical runs can be
      // re-classified from existing data (cost vs cap, turns vs limit) if
      // analytics ever wants it.
      await handle.db.execute(sql`ALTER TABLE playbook_runs ADD COLUMN IF NOT EXISTS termination_reason TEXT`);
    },
  },
  {
    version: 18,
    description: "Add scope + profile_ids columns to user_integrations for per-agent integration scoping (mirrors user_secrets)",
    up: async (handle) => {
      // Default 'all' preserves existing behavior: every connected
      // integration is available to every agent owned by that user.
      // Flipping a row to scope='agents' restricts it to the profiles
      // listed in profile_ids — the orchestrator filters MCP injection
      // by this gate so a coding agent doesn't suddenly see teller_*
      // tools just because the user has a bank connected.
      await handle.db.execute(sql`ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'all'`);
      await handle.db.execute(sql`ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS profile_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
    },
  },
  // version 19: previously created telegram_playbook_threads.
  // Moved to @vonzio/plugin-telegram (Phase 3D.1d.1). See v14's
  // comment for why removing the entry is safe.
  {
    version: 20,
    description: "Re-encrypt all stored ciphertexts with the new HKDF info string (legacy salt 'reclaude-encryption' → 'vonzio-encryption'). No-op on fresh installs; one-shot rewrite on installs that predate this version.",
    up: async (handle) => {
      // ENCRYPTION_KEY is required for both decrypt (legacy salt) and
      // encrypt (new salt). If it's missing we can't decrypt anything;
      // fresh installs with empty tables will also have no rows to
      // process, so a missing key only matters when there's data to
      // migrate — surface that loudly.
      const encryptionKey = process.env.ENCRYPTION_KEY;
      const tables: Array<{ table: string; pk: string; columns: string[] }> = [
        { table: "api_keys",          pk: "id", columns: ["encrypted_api_key", "encrypted_auth_token"] },
        { table: "git_providers",     pk: "id", columns: ["encrypted_token"] },
        { table: "user_integrations", pk: "id", columns: ["encrypted_config"] },
        { table: "user_secrets",      pk: "id", columns: ["encrypted_value"] },
      ];

      // Count what we'd touch so we can early-exit cleanly on empty DBs
      // (the typical OSS first-install path) and so logs are honest about
      // the migration's scope.
      let totalRows = 0;
      for (const { table } of tables) {
        const r = await handle.db.execute<{ cnt: number }>(
          sql.raw(`SELECT COUNT(*)::int AS cnt FROM "${table}"`),
        );
        totalRows += (r.rows[0] as { cnt: number } | undefined)?.cnt ?? 0;
      }
      if (totalRows === 0) {
        console.log(`  migration 20: no encrypted rows in this database — skipping re-encryption`);
        return;
      }
      if (!encryptionKey) {
        throw new Error(
          "Migration 20 requires ENCRYPTION_KEY to be set (re-encrypts " +
            `${totalRows} existing ciphertexts from the legacy salt). Set ENCRYPTION_KEY ` +
            "to the same value the prior process used, then restart.",
        );
      }

      let processed = 0;
      for (const { table, pk, columns } of tables) {
        // We can't use the typed schema for a generic loop, so all queries
        // here go through raw SQL. Column names are hardcoded literals from
        // the table descriptor above — no user input touches the SQL string.
        const colList = ["id", ...columns].map((c) => `"${c}"`).join(", ");
        const rows = await handle.db.execute(sql.raw(`SELECT ${colList} FROM "${table}"`));
        for (const raw of rows.rows) {
          const row = raw as Record<string, string | null>;
          const updates: Record<string, string> = {};
          for (const col of columns) {
            const ciphertext = row[col];
            if (!ciphertext) continue; // nullable column with no value
            try {
              const plaintext = decryptLegacy(ciphertext, encryptionKey);
              updates[col] = encrypt(plaintext, encryptionKey);
            } catch (err) {
              throw new Error(
                `Migration 20 failed to decrypt ${table}.${col} for ${pk}=${row[pk]} — ` +
                  `is ENCRYPTION_KEY the same value used to write this data? ` +
                  `(${err instanceof Error ? err.message : String(err)})`,
              );
            }
          }
          if (Object.keys(updates).length === 0) continue;
          // Build the SET clause + parameter list via drizzle's sql template
          // so values are properly parameterized (no string interpolation
          // into the SQL string). Ciphertexts are hex/colon-formatted ASCII
          // so injection isn't a real risk here, but parameters are cleaner.
          const setFragments = Object.entries(updates).map(
            ([col, val]) => sql`${sql.raw(`"${col}"`)} = ${val}`,
          );
          const setClause = sql.join(setFragments, sql`, `);
          await handle.db.execute(
            sql`UPDATE ${sql.raw(`"${table}"`)} SET ${setClause} WHERE ${sql.raw(`"${pk}"`)} = ${row[pk]}`,
          );
          processed += 1;
        }
      }
      console.log(`  migration 20: re-encrypted ${processed} row(s) across ${tables.length} tables`);
    },
  },
  {
    version: 21,
    description: "Add nullable org_id column + single-column index to workspaces, playbooks, memories, invites, api_keys, events (populated by cp-server in SaaS; stays NULL in OSS)",
    up: async (handle) => {
      // Postgres supports transactional DDL, so either all 12 statements
      // apply or none — no half-migrated state on partial failure.
      await handle.db.transaction(async (tx) => {
        const tables = ["workspaces", "playbooks", "memories", "invites", "api_keys", "events"];
        for (const table of tables) {
          await tx.execute(sql.raw(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS org_id TEXT`));
          await tx.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ${table}_org_id_idx ON ${table}(org_id)`));
        }
      });
    },
  },
  {
    version: 22,
    description: "Add plugin_storage table backing ctx.storage (PluginStorageKv): per-plugin namespaced key/value store, filtered server-side by plugin_id",
    up: async (handle) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS plugin_storage (
        plugin_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value JSONB NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (plugin_id, key)
      )`);
      await handle.db.execute(
        sql`CREATE INDEX IF NOT EXISTS plugin_storage_plugin_idx ON plugin_storage(plugin_id)`,
      );
    },
  },
  {
    version: 23,
    description: "Add api_keys.base_url: per-key OpenAI-compatible endpoint override (OpenRouter/Azure/vLLM/LM Studio); null = server default",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS base_url TEXT`);
    },
  },
  {
    version: 24,
    description: "Add workspaces.api_key_id_override: per-conversation key override (cross-key model selection); null = profile key",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS api_key_id_override TEXT`);
    },
  },
  {
    version: 25,
    description: "Add documents table: per-agent (profile) knowledge files mounted read-only into containers at /knowledge for agentic retrieval (Read/Grep/Glob)",
    up: async (handle) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        user_id TEXT,
        name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content_b64 TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS documents_profile_id_idx ON documents (profile_id)`);
    },
  },
  {
    version: 26,
    description: "Add documents.session_id: scopes a knowledge doc to a single workspace (NULL = agent-level, shared across all the agent's chats)",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS session_id TEXT`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS documents_session_id_idx ON documents (session_id)`);
    },
  },
  {
    version: 27,
    description: "Add profiles.is_default: the user's default agent (preselected in the new-chat picker). At most one per user, enforced in ProfileService.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false`);
      // Backfill: mark each user's earliest profile as their default so existing
      // accounts get one without manual action. user_id NULL (shared) excluded.
      await handle.db.execute(sql`
        UPDATE profiles SET is_default = true
        WHERE id IN (
          SELECT DISTINCT ON (user_id) id FROM profiles
          WHERE user_id IS NOT NULL
          ORDER BY user_id, created_at ASC
        )
      `);
    },
  },
  {
    version: 28,
    description: "Replace 'star' with 'pin': migrate starred workspaces to pinned (pinned now means top-group + always-on, exempt from the idle sweeper).",
    up: async (handle) => {
      await handle.db.execute(sql`UPDATE workspaces SET pinned = true WHERE starred = true AND pinned = false`);
    },
  },
  {
    version: 29,
    description: "Skills bundle support: archive_key (zip in SkillStorage), size_bytes, manifest (file list). NULL = legacy single-file skill.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE skills ADD COLUMN IF NOT EXISTS archive_key TEXT`);
      await handle.db.execute(sql`ALTER TABLE skills ADD COLUMN IF NOT EXISTS size_bytes INTEGER`);
      await handle.db.execute(sql`ALTER TABLE skills ADD COLUMN IF NOT EXISTS manifest JSONB`);
    },
  },
  {
    version: 30,
    description: "Platform MCP capability gating: profiles.platform_capabilities (opt-in groups for gated agent-facing platform tools).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS platform_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb`);
    },
  },
  {
    version: 31,
    description: "Device-authorization flow (RFC 8628) for the CLI: device_codes table.",
    up: async (handle) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS device_codes (
        id TEXT PRIMARY KEY,
        device_code TEXT NOT NULL,
        user_code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        user_id TEXT,
        org_id TEXT,
        client_name TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_polled_at TEXT
      )`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS device_codes_device_code_idx ON device_codes(device_code)`);
      await handle.db.execute(sql`CREATE INDEX IF NOT EXISTS device_codes_user_code_idx ON device_codes(user_code)`);
    },
  },
  {
    version: 32,
    description: "GitHub App git providers: git_providers.installation_id (installation access tokens minted on demand; auth_method may now be 'github_app').",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE git_providers ADD COLUMN IF NOT EXISTS installation_id TEXT`);
    },
  },
  {
    version: 33,
    description: "Per-port public preview: workspaces.public_ports (jsonb array of publicly-reachable container ports; complements the legacy public_preview master flag).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS public_ports JSONB NOT NULL DEFAULT '[]'::jsonb`);
    },
  },
  {
    version: 34,
    description: "Public-with-code preview: workspaces.preview_codes (jsonb map port → {code_enc, code_version}; a third per-port access mode between private and fully public).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS preview_codes JSONB NOT NULL DEFAULT '{}'::jsonb`);
    },
  },
  {
    version: 35,
    description: "Docker-in-Docker access (feature 0001): profiles.docker_access flag gating nested-daemon workspaces.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS docker_access BOOLEAN NOT NULL DEFAULT false`);
    },
  },
  {
    version: 36,
    description: "Configurable workspace memory (feature 0041): profiles.memory_limit (nullable Docker memory string; null = global session default).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS memory_limit TEXT`);
    },
  },
  {
    version: 37,
    description: "Anthropic OAuth sign-in: api_keys.token_expires_at (ISO; null for non-OAuth keys and legacy pasted setup-tokens). Codex keys keep reading expiry from the JWT; Anthropic access tokens are opaque so expiry must be persisted at exchange/refresh time.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS token_expires_at TEXT`);
    },
  },
  {
    version: 38,
    description: "OpenCode sign-in: api_keys.account_id (non-secret account routing id issued with an OAuth token — the OpenCode organization; null for every other provider).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS account_id TEXT`);
    },
  },
  {
    version: 39,
    description: "Lighter agents: a saved \"every tool\" list becomes the standard set (it never limited anything before), and agents that have playbooks keep the platform tools, now opt-in.",
    up: async (handle) => {
      const everyTool = JSON.stringify([
        "Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "Bash", "WebFetch", "WebSearch", "Agent", "Skill", "ToolSearch", "EnterPlanMode", "ExitPlanMode", "TodoWrite", "AskUserQuestion", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TaskOutput", "TaskStop", "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "Mcp", "ListMcpResources", "ReadMcpResource", "Config", "Monitor", "LSP", "SendUserMessage",
      ]);
      await handle.db.execute(sql`UPDATE profiles SET default_tools = '[]'::jsonb
        WHERE default_tools @> ${everyTool}::jsonb AND default_tools <@ ${everyTool}::jsonb`);
      await handle.db.execute(sql`UPDATE profiles SET platform_capabilities = platform_capabilities || '["platform_tools"]'::jsonb
        WHERE NOT platform_capabilities @> '["platform_tools"]'::jsonb
          AND id IN (SELECT profile_id FROM playbooks)`);
    },
  },
  {
    version: 40,
    description: "Small model: profiles.small_model (the agent's model for side work such as web page summaries; null = the main model).",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS small_model TEXT`);
    },
  },
  {
    version: 41,
    description: "Tool lists: correct the names of the two MCP resource tools, and drop tools the Agent SDK no longer has.",
    up: async (handle) => {
      const working = ["Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "Bash", "WebFetch", "WebSearch", "Agent", "Skill", "ToolSearch", "EnterPlanMode", "ExitPlanMode", "AskUserQuestion", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TaskStop", "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "ListMcpResourcesTool", "ReadMcpResourceTool", "Monitor"];
      const gone = ["TodoWrite", "TaskOutput", "Mcp", "Config", "LSP", "SendUserMessage"];
      for (const [table, column] of [[sql`profiles`, sql`default_tools`], [sql`subagents`, sql`tools`]]) {
        await handle.db.execute(sql`UPDATE ${table} SET ${column} =
          replace(replace(${column}::text, '"ListMcpResources"', '"ListMcpResourcesTool"'), '"ReadMcpResource"', '"ReadMcpResourceTool"')::jsonb
          WHERE ${column} @> '["ListMcpResources"]'::jsonb OR ${column} @> '["ReadMcpResource"]'::jsonb`);
        // Only while a working tool is left: an empty list means the standard
        // set, which would give a shell to an agent that had none.
        await handle.db.execute(sql`UPDATE ${table} SET ${column} = ${column} - ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(gone)}::jsonb))
          WHERE jsonb_typeof(${column}) = 'array'
            AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(${JSON.stringify(gone)}::jsonb) t WHERE ${column} @> jsonb_build_array(t))
            AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(${JSON.stringify(working)}::jsonb) t WHERE ${column} @> jsonb_build_array(t))`);
      }
    },
  },
  {
    version: 42,
    description: "Connections: connection_models, the models each person last used with each of their keys.",
    up: async (handle) => {
      await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS connection_models (
        user_id TEXT NOT NULL,
        api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        model TEXT,
        small_model TEXT,
        PRIMARY KEY (user_id, api_key_id)
      )`);
    },
  },
  {
    version: 43,
    description: "Agents no longer linked to git connections that were deleted: they kept them from using another.",
    up: async (handle) => {
      await handle.db.execute(sql`UPDATE profiles SET git_provider_ids = COALESCE((
          SELECT jsonb_agg(x.id ORDER BY x.n) FROM jsonb_array_elements_text(git_provider_ids) WITH ORDINALITY x(id, n)
          WHERE x.id IN (SELECT id FROM git_providers)), '[]'::jsonb)
        WHERE jsonb_typeof(git_provider_ids) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(git_provider_ids) x WHERE x NOT IN (SELECT id FROM git_providers))`);
      await handle.db.execute(sql`UPDATE profiles SET git_provider_id = git_provider_ids ->> 0
        WHERE git_provider_id IS NOT NULL AND git_provider_id NOT IN (SELECT id FROM git_providers)`);
    },
  },
  {
    version: 44,
    description: "Chats: agent_session, the agent's own record of the conversation, to resume it after a server restart.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS agent_session JSONB`);
    },
  },
  {
    version: 45,
    description: "Agents: turn_timeout_seconds, the most one message may take. Null: the server's TASK_TIMEOUT_SECONDS.",
    up: async (handle) => {
      await handle.db.execute(sql`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS turn_timeout_seconds INTEGER`);
    },
  },
];

/**
 * Run all pending migrations.
 * Safe to call on every startup — only runs migrations that haven't been applied yet.
 */
export async function runMigrations(handle: DB): Promise<void> {
  // Create migrations tracking table
  await handle.db.execute(sql`CREATE TABLE IF NOT EXISTS _migrations (
    version INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  // Get current version
  const rows = await handle.db.execute<{ version: number }>(
    sql`SELECT version FROM _migrations ORDER BY version DESC LIMIT 1`,
  );
  const currentVersion = rows.rows.length > 0 ? (rows.rows[0] as { version: number }).version : -1;

  // Run pending migrations
  const pending = migrations.filter((m) => m.version > currentVersion);
  if (pending.length === 0) return;

  for (const migration of pending) {
    console.log(`Running migration ${migration.version}: ${migration.description}`);
    await migration.up(handle);
    await handle.db.execute(
      sql`INSERT INTO _migrations (version, description, applied_at) VALUES (${migration.version}, ${migration.description}, ${new Date().toISOString()})`,
    );
  }

  console.log(`Applied ${pending.length} migration(s). Current version: ${migrations[migrations.length - 1].version}`);
}
