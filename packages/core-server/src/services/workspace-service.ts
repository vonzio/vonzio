import { and, eq, sql } from "drizzle-orm";
import type { DrizzleDB } from "../db/index.js";
import { schema } from "../db/index.js";
import { SessionRegistry } from "../container/session-registry.js";
import type { ContainerManager } from "@vonzio/shared";
import type { Workspace, WorkspaceStatus } from "@vonzio/shared";
import type { SessionPresenceRegistry } from "../lib/session-presence.js";
import { removeSessionVolumes } from "../container/session-volumes.js";
import { withoutTaskText } from "../lib/erased-task.js";

export interface WorkspaceFilters {
  userId?: string;
  /**
   * When set, the WHERE clause requires user_id AND org_id to match
   * (defense in depth). Undefined on OSS deployments — falls back to
   * plain user_id filtering, preserving the OSS behaviour unchanged.
   */
  orgId?: string;
  status?: WorkspaceStatus;
  /** Default true; pass false to hide archived workspaces. */
  includeArchived?: boolean;
  /** When true, only return starred workspaces. */
  starredOnly?: boolean;
  page?: number;
  limit?: number;
}

/** What `delete` needs besides the database and Docker. */
export interface SessionCleanup {
  /** Stop the session's running and queued work, and accept no more. */
  stopSession: (sessionId: string) => Promise<void>;
  eventLog: { delete: (sessionId: string) => void };
}

export class WorkspaceService {
  constructor(
    private db: DrizzleDB,
    private registry: SessionRegistry,
    private containerManager: ContainerManager,
    private sessionPresence: SessionPresenceRegistry,
    private cleanup?: SessionCleanup,
  ) {}

  get(sessionId: string): Workspace | null {
    return this.registry.get(sessionId);
  }

  async list(filters: WorkspaceFilters = {}): Promise<{ workspaces: Workspace[]; total: number }> {
    let all: Workspace[];
    if (filters.userId) {
      all = filters.status
        ? this.registry.listByUserAndStatus(filters.userId, filters.status)
        : this.registry.listByUser(filters.userId);
    } else {
      all = filters.status
        ? this.registry.listByStatus(filters.status)
        : this.registry.listAll();
    }

    // Started ahead of a first message: not a chat yet.
    all = all.filter((w) => !w.prepared);

    // Org-scoped filter (defense in depth): when orgId is provided,
    // the in-memory Workspace row's org_id must match. Workspaces
    // created without an org_id (legacy OSS rows that pre-date the v9
    // backfill, or OSS deployments where no OrgContext is ever set)
    // are filtered out by intent when an orgId is required.
    if (filters.orgId) {
      all = all.filter((w) => w.org_id === filters.orgId);
    }

    // Merge in expired workspaces from the DB. The registry deletes
    // expired sessions from its in-memory map (to bound memory) so
    // without this the API hides them entirely — bug the user reported
    // on v0.1.81 where 91 expired workspaces were invisible. Skip the
    // DB query when the caller asked for a non-expired status filter
    // (no expired rows would match anyway, save the round-trip). The
    // org filter is pushed down to the SQL WHERE clause via
    // listInactiveFromDB(userId, orgId), avoiding a fetch-then-JS-filter
    // step that would pull cross-tenant rows through the wire.
    if (!filters.status || filters.status === "expired") {
      const inactive = await this.registry.listInactiveFromDB(filters.userId, filters.orgId);
      all = all.concat(inactive);
    }

    // Exclude playbook-execution workspaces (session_id starts with "pb-")
    // from the chat list UNLESS the user has actively engaged with them
    // on a chat surface (telegram claim via inline keyboard, slack
    // reply in thread, etc.). The SessionPresenceRegistry aggregates
    // engagement across every registered provider so claimed playbook
    // conversations stay visible even when the standard pb-* filter
    // would drop them.
    const claimedPbSessions = await this.sessionPresence.listEngagedSessionIds();
    all = all.filter((w) => !w.session_id.startsWith("pb-") || claimedPbSessions.has(w.session_id));

    // Optional flag-based filters (default behavior unchanged: archived included, all stars).
    if (filters.includeArchived === false) {
      all = all.filter((w) => !w.archived);
    }
    if (filters.starredOnly) {
      all = all.filter((w) => w.starred);
    }

    // Sort by last_active_at descending so newest sessions always appear first
    all.sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));

    const page = filters.page ?? 1;
    const limit = filters.limit ?? 200;
    const offset = (page - 1) * limit;

    return {
      workspaces: all.slice(offset, offset + limit),
      total: all.length,
    };
  }

  async update(sessionId: string, fields: { name?: string; starred?: boolean; pinned?: boolean; archived?: boolean; tags?: string[]; public_preview?: boolean; public_ports?: string[]; preview_codes?: Record<string, { code_enc: string; code_version: number }>; model_override?: string | null; api_key_id_override?: string | null; last_run_model?: string | null }, opts: { orgId?: string } = {}): Promise<Workspace | null> {
    // Expired sessions live only in the DB (SessionRegistry deletes them
    // from its in-memory Map on reap). The old early-return here meant
    // the user couldn't change `model_override`, `name`, `starred`, etc.
    // on a session listed under Earlier in the sidebar. Allow metadata
    // updates against the DB row even when the in-memory session is gone.
    const workspace = this.registry.get(sessionId);

    if (workspace) {
      if (fields.name !== undefined) workspace.name = fields.name;
      if (fields.starred !== undefined) workspace.starred = fields.starred;
      if (fields.pinned !== undefined) workspace.pinned = fields.pinned;
      if (fields.archived !== undefined) workspace.archived = fields.archived;
      if (fields.tags !== undefined) workspace.tags = fields.tags;
      if (fields.public_preview !== undefined) workspace.public_preview = fields.public_preview;
      if (fields.public_ports !== undefined) workspace.public_ports = fields.public_ports;
      if (fields.preview_codes !== undefined) workspace.preview_codes = fields.preview_codes;
      if (fields.model_override !== undefined) workspace.model_override = fields.model_override;
      if (fields.api_key_id_override !== undefined) workspace.api_key_id_override = fields.api_key_id_override || null;
      if (fields.last_run_model !== undefined) workspace.last_run_model = fields.last_run_model;
    }

    const dbUpdate: Record<string, unknown> = {};
    if (fields.name !== undefined) dbUpdate.name = fields.name;
    if (fields.starred !== undefined) dbUpdate.starred = fields.starred;
    if (fields.pinned !== undefined) dbUpdate.pinned = fields.pinned;
    if (fields.archived !== undefined) dbUpdate.archived = fields.archived;
    if (fields.tags !== undefined) dbUpdate.tags = fields.tags;
    if (fields.public_preview !== undefined) dbUpdate.public_preview = fields.public_preview;
    if (fields.public_ports !== undefined) dbUpdate.public_ports = fields.public_ports;
    if (fields.preview_codes !== undefined) dbUpdate.preview_codes = fields.preview_codes;
    if (fields.model_override !== undefined) dbUpdate.model_override = fields.model_override;
    if (fields.api_key_id_override !== undefined) dbUpdate.api_key_id_override = fields.api_key_id_override || null;
    if (fields.last_run_model !== undefined) dbUpdate.last_run_model = fields.last_run_model;

    if (Object.keys(dbUpdate).length > 0) {
      // Defense in depth: when caller supplied an org context, require
      // BOTH session_id AND org_id to match. Without orgId, behaviour
      // is unchanged (OSS path).
      const whereExpr = opts.orgId
        ? and(
            eq(schema.workspaces.session_id, sessionId),
            eq(schema.workspaces.org_id, opts.orgId),
          )
        : eq(schema.workspaces.session_id, sessionId);
      const result = await this.db
        .update(schema.workspaces)
        .set(dbUpdate)
        .where(whereExpr)
        .returning();
      // If the in-memory session was gone (expired) we still want the
      // dashboard to see the updated row reflected — load it from the
      // DB return value via listInactiveFromDB's shape. Cheaper: just
      // pick one of the rows we mutated.
      if (!workspace && result.length > 0) {
        const row = result[0];
        return {
          session_id: row.session_id,
          container_id: row.container_id,
          user_id: row.user_id ?? "",
          org_id: row.org_id ?? null,
          profile_id: row.profile_id,
          name: row.name ?? null,
          pinned: row.pinned,
          starred: row.starred,
          tags: row.tags,
          archived: row.archived,
          last_opened_at: row.last_opened_at ?? null,
          persistent: row.persistent,
          volume_id: row.volume_id ?? null,
          volume_expires_at: row.volume_expires_at ?? null,
          public_preview: row.public_preview,
          public_ports: row.public_ports ?? [],
          preview_codes: row.preview_codes ?? {},
          model_override: row.model_override ?? null,
          api_key_id_override: row.api_key_id_override ?? null,
          last_run_model: row.last_run_model ?? null,
          status: row.status as WorkspaceStatus,
          last_active_at: row.last_active_at,
          created_at: row.created_at,
          expires_at: row.expires_at,
        };
      }
    }

    return workspace;
  }

  async terminate(sessionId: string): Promise<boolean> {
    const session = this.registry.get(sessionId);
    if (!session) return false;

    if (session.container_id) {
      try {
        await this.containerManager.removeContainer(session.container_id, true);
      } catch {
        // Container may already be gone
      }
    }

    this.registry.setStatus(sessionId, "expired");
    this.registry.remove(sessionId);
    return true;
  }

  /**
   * Fully delete a workspace: stop its work, tear down any live container,
   * erase its volumes, conversation log and documents, then drop the row
   * from the DB and the in-memory registry entry. The row goes last: if the
   * files can't be erased this throws, and the workspace is still there to
   * delete again. Unlike
   * `terminate`, this works for already-expired workspaces (which are
   * absent from the in-memory map and stay around in the DB as
   * history). Used by the dashboard's trash-icon action — users
   * expect "Delete" to mean gone, not just hidden.
   *
   * Returns the row's user_id when found (so callers can do their own
   * ownership check before calling), or null when the row doesn't
   * exist. Caller is responsible for the auth gate.
   */
  /**
   * Returns the owner info (user_id and org_id) for a workspace so the
   * caller can run an ownership/admin gate before calling `delete`.
   * Returns the row's user_id and org_id when found, or null when no
   * row exists. The caller is responsible for the auth check.
   */
  async findOwnerForDelete(sessionId: string): Promise<{ userId: string | null; orgId: string | null } | null> {
    const live = this.registry.get(sessionId);
    if (live) {
      return { userId: live.user_id, orgId: live.org_id ?? null };
    }
    const rows = await this.db
      .select({
        user_id: schema.workspaces.user_id,
        org_id: schema.workspaces.org_id,
        container_id: schema.workspaces.container_id,
      })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.session_id, sessionId))
      .limit(1);
    if (rows.length === 0) return null;
    return { userId: rows[0].user_id ?? null, orgId: rows[0].org_id ?? null };
  }

  async delete(sessionId: string, opts: { orgId?: string } = {}): Promise<boolean> {
    const live = this.registry.get(sessionId);
    let containerId: string | null = live?.container_id ?? null;
    let volumeId: string | null = live?.volume_id ?? null;
    if (!live) {
      // Expired workspaces aren't in the in-memory registry; load the
      // container id from DB so we can still try to tear it down.
      const lookupExpr = opts.orgId
        ? and(
            eq(schema.workspaces.session_id, sessionId),
            eq(schema.workspaces.org_id, opts.orgId),
          )
        : eq(schema.workspaces.session_id, sessionId);
      const rows = await this.db
        .select({ container_id: schema.workspaces.container_id, volume_id: schema.workspaces.volume_id })
        .from(schema.workspaces)
        .where(lookupExpr)
        .limit(1);
      if (rows.length === 0) return false;
      containerId = rows[0].container_id ?? null;
      volumeId = rows[0].volume_id ?? null;
    }
    if (this.cleanup) {
      await this.cleanup.stopSession(sessionId);
      // Work that was starting may have been given a container meanwhile.
      containerId = live?.container_id ?? containerId;
      volumeId = live?.volume_id ?? volumeId;
    }
    if (containerId) {
      try {
        await this.containerManager.removeContainer(containerId, true);
      } catch {
        // Container already gone — normal for expired workspaces.
      }
    }
    await removeSessionVolumes(this.containerManager, sessionId, volumeId);
    this.cleanup?.eventLog.delete(sessionId);
    await this.db.delete(schema.documents).where(eq(schema.documents.session_id, sessionId));
    await this.eraseTaskText(sessionId);
    if (live) this.registry.remove(sessionId);
    // Defense in depth: scope DELETE to org_id when supplied so we
    // can't accidentally cross-tenant delete via a smuggled session_id.
    const whereExpr = opts.orgId
      ? and(
          eq(schema.workspaces.session_id, sessionId),
          eq(schema.workspaces.org_id, opts.orgId),
        )
      : eq(schema.workspaces.session_id, sessionId);
    await this.db.delete(schema.workspaces).where(whereExpr);
    return true;
  }

  /** The rows of its messages stay, for the usage figures. */
  private async eraseTaskText(sessionId: string): Promise<void> {
    const tasks = await this.db.select().from(schema.tasks).where(eq(schema.tasks.session_id, sessionId));
    for (const task of tasks) {
      const { prompt, error, claude_md, workspace, output_schema, result } = withoutTaskText(task);
      await this.db.update(schema.tasks)
        .set({ prompt, error, claude_md, workspace, output_schema, result })
        .where(eq(schema.tasks.id, task.id));
    }
  }
}
