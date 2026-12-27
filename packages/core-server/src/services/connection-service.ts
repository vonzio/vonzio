/**
 * The connection in use: the key and models of the person's default agent, and
 * the models they last used with each of their other connections, so switching
 * back brings them back too.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { ConnectionsState, Profile } from "@vonzio/shared";
import type { DrizzleDB } from "../db/index.js";
import { schema } from "../db/index.js";
import type { ApiKeyService } from "./api-key-service.js";
import type { ProfileService } from "./profile-service.js";

export interface UseConnectionInput {
  key_id: string;
  /** Absent = the model last used with this connection, else the provider's default. */
  model?: string;
  /** null = none: the main model does it. */
  small_model?: string | null;
}

export class ConnectionService {
  constructor(
    private db: DrizzleDB,
    private profileService: ProfileService,
    private apiKeyService: ApiKeyService,
    private opts: {
      /** Of these agents, the ones managed by an organization: never changed here. */
      managedAgentIds?: (ids: string[]) => Promise<Set<string>>;
      /** Updates one chat, in memory and in the database. */
      updateChat?: (sessionId: string, fields: { api_key_id_override?: string; model_override?: null }) => Promise<unknown>;
    } = {},
  ) {}

  /** The person's own agents, the default one first. */
  private async ownAgents(userId: string): Promise<Profile[]> {
    const own = (await this.profileService.list(userId)).filter((p) => p.user_id === userId);
    const managed = await this.opts.managedAgentIds?.(own.map((p) => p.id));
    return managed?.size ? own.filter((p) => !managed.has(p.id)) : own;
  }

  async state(userId: string): Promise<ConnectionsState> {
    const agents = await this.ownAgents(userId);
    const models: ConnectionsState["models"] = {};
    // From the least to the most telling: other agents, last use, the default agent.
    for (const a of [...agents].reverse()) if (a.api_key_id) models[a.api_key_id] = modelsOf(a);
    for (const row of await this.db.select().from(schema.connectionModels).where(eq(schema.connectionModels.user_id, userId))) {
      models[row.api_key_id] = { model: row.model, small_model: row.small_model };
    }
    const agent = agents[0];
    if (agent?.api_key_id) models[agent.api_key_id] = modelsOf(agent);
    return { agent: agent ? { id: agent.id, name: agent.name } : null, in_use: agent?.api_key_id || null, models };
  }

  /** Put a connection to use. Returns null when the person can't use that key.
   *  One at a time per person, so a slow one can't undo the next. */
  use(userId: string, role: string, input: UseConnectionInput): Promise<ConnectionsState | null> {
    const turn = (this.turns.get(userId) ?? Promise.resolve()).then(() => this.apply(userId, role, input));
    const settled = turn.then(() => {}, () => {}).then(() => { if (this.turns.get(userId) === settled) this.turns.delete(userId); });
    this.turns.set(userId, settled);
    return turn;
  }

  /** Give a person's first key to their default agent, made when they have
   *  none, so a chat works at once. */
  async giveFirst(userId: string, role: string, keyId: string): Promise<void> {
    if ((await this.ownAgents(userId)).every((p) => !p.api_key_id)) await this.use(userId, role, { key_id: keyId });
  }

  private turns = new Map<string, Promise<void>>();

  private async apply(userId: string, role: string, input: UseConnectionInput): Promise<ConnectionsState | null> {
    if (!(await this.apiKeyService.isAccessible(input.key_id, userId, role))) return null;
    const key = await this.apiKeyService.get(input.key_id);
    if (!key) return null;
    const before = await this.state(userId);
    const agent = (await this.ownAgents(userId))[0];

    const switching = agent?.api_key_id !== key.id;
    const known = before.models[key.id];
    const model = input.model?.trim() || known?.model;
    const small = input.small_model !== undefined ? input.small_model?.trim() || null : known?.small_model;

    let next: Profile | null;
    if (!agent) {
      next = await this.profileService.create({ name: "default", provider: key.provider, api_key_id: key.id, model: model ?? undefined, small_model: small ?? null }, userId, role);
    } else {
      if (switching) {
        if (agent.api_key_id) await this.remember(userId, agent.api_key_id, modelsOf(agent));
        await this.settleChats(agent.id, agent.api_key_id);
      }
      next = await this.profileService.update(agent.id, {
        api_key_id: key.id,
        provider: key.provider,
        // Without a known model the agent gets the provider's default.
        ...(model ? { model } : {}),
        small_model: small ?? null,
      }, role);
    }
    if (next) await this.remember(userId, key.id, modelsOf(next));
    return this.state(userId);
  }

  private async remember(userId: string, keyId: string, m: { model: string | null; small_model: string | null }): Promise<void> {
    await this.db.insert(schema.connectionModels)
      .values({ user_id: userId, api_key_id: keyId, ...m })
      .onConflictDoUpdate({ target: [schema.connectionModels.user_id, schema.connectionModels.api_key_id], set: m });
  }

  /** A chat with a model of its own keeps the connection that model came from,
   *  or goes back to the agent's model when that connection was removed. */
  private async settleChats(agentId: string, oldKeyId: string | undefined): Promise<void> {
    if (!this.opts.updateChat) return;
    const chats = await this.db.select({ id: schema.workspaces.session_id }).from(schema.workspaces)
      .where(and(eq(schema.workspaces.profile_id, agentId), isNotNull(schema.workspaces.model_override), isNull(schema.workspaces.api_key_id_override)));
    for (const chat of chats) await this.opts.updateChat(chat.id, oldKeyId ? { api_key_id_override: oldKeyId } : { model_override: null });
  }
}

const modelsOf = (p: Profile) => ({ model: p.model ?? null, small_model: p.small_model ?? null });
