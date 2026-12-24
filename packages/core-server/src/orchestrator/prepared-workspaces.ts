import { randomUUID } from "node:crypto";
import type { Profile } from "@vonzio/shared";
import type { SessionRegistry } from "../container/session-registry.js";
import type { Orchestrator } from "./orchestrator.js";

export interface PrepareRequest {
  connectionId: string;
  userId: string;
  orgId: string | null;
  profile: Profile;
  model: string | null;
  apiKeyId: string | null;
}

interface Prepared {
  sessionId: string;
  connectionId: string;
  /** What it was prepared for: the agent, and the model picked for the chat. */
  key: string;
  profileId: string;
  ready: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface Logger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

/**
 * Workspaces started when a user opens "New task", so the seconds they spend
 * typing are not spent waiting afterwards. At most one per user. The chat that
 * starts next takes it over; otherwise it is removed.
 */
export class PreparedWorkspaces {
  private byUser = new Map<string, Prepared>();

  constructor(
    private registry: Pick<SessionRegistry, "registerPrepared" | "adoptPrepared">,
    private orchestrator: Pick<Orchestrator, "prepareWorkspace" | "discardPrepared">,
    private config: { max: number; ttlMs: number },
    private log: Logger,
  ) {}

  /** Prepare a workspace, or keep the one that already fits. Returns the id of
   *  a newly started one. Never throws: it is only a head start. */
  prepare(req: PrepareRequest): string | null {
    if (this.config.max <= 0) return null;
    const key = JSON.stringify([req.profile.id, req.model, req.apiKeyId]);
    const current = this.byUser.get(req.userId);
    if (current && current.key === key && current.connectionId === req.connectionId) {
      clearTimeout(current.timer);
      current.timer = this.expiry(req.userId, current.sessionId);
      return null;
    }
    if (current) this.discard(req.userId);
    if (this.byUser.size >= this.config.max) return null;

    const sessionId = randomUUID();
    const session = this.registry.registerPrepared(
      sessionId, req.userId, req.profile.id, req.profile.persistent_sessions ?? false, req.orgId,
    );
    session.model_override = req.model;
    session.api_key_id_override = req.apiKeyId;
    const entry: Prepared = {
      sessionId, connectionId: req.connectionId, key, profileId: req.profile.id, ready: false,
      timer: this.expiry(req.userId, sessionId),
    };
    this.byUser.set(req.userId, entry);
    this.orchestrator.prepareWorkspace(sessionId, req.profile).then(
      () => {
        entry.ready = true;
        this.log.info({ sessionId }, "workspace prepared");
      },
      (err: unknown) => {
        // The message itself will hit the same problem and report it.
        this.log.warn({ sessionId, err }, "could not prepare a workspace");
        entry.ready = true;
        if (this.byUser.get(req.userId) === entry) this.discard(req.userId);
      },
    );
    return sessionId;
  }

  /** A chat with this agent starts: hand over its prepared workspace, if any. */
  async take(connectionId: string, userId: string, profileId: string): Promise<string | null> {
    const entry = this.byUser.get(userId);
    if (!entry || entry.connectionId !== connectionId || entry.profileId !== profileId) return null;
    clearTimeout(entry.timer);
    this.byUser.delete(userId);
    const session = await this.registry.adoptPrepared(entry.sessionId);
    return session ? entry.sessionId : null;
  }

  /** The connection that asked for it is gone. */
  connectionClosed(connectionId: string): void {
    for (const [userId, entry] of this.byUser) {
      if (entry.connectionId === connectionId) this.discard(userId);
    }
  }

  /** Make room for a workspace this user needs now. */
  async reclaim(userId: string): Promise<boolean> {
    // One still being prepared may be the very caller; it can't wait for itself.
    if (!this.byUser.get(userId)?.ready) return false;
    await this.discard(userId);
    return true;
  }

  async discardAll(): Promise<void> {
    await Promise.all([...this.byUser.keys()].map((userId) => this.discard(userId)));
  }

  private expiry(userId: string, sessionId: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      if (this.byUser.get(userId)?.sessionId === sessionId) this.discard(userId);
    }, this.config.ttlMs);
    timer.unref();
    return timer;
  }

  private discard(userId: string): Promise<void> {
    const entry = this.byUser.get(userId);
    if (!entry) return Promise.resolve();
    clearTimeout(entry.timer);
    this.byUser.delete(userId);
    return this.orchestrator.discardPrepared(entry.sessionId).catch((err: unknown) => {
      this.log.warn({ sessionId: entry.sessionId, err }, "could not remove a prepared workspace");
    });
  }
}
