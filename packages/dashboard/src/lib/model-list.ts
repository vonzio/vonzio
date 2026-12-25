/** What the composer's model picker shows: recent models, folded versions, search. */
import type { KeyModelGroup, ProfileModel, ProfileSummary, WorkspaceSummary } from "../api/client.js";
import { PROVIDER_LABELS } from "./model-display.js";

export interface ModelChoice {
  model: ProfileModel;
  group: KeyModelGroup;
}

const MONTH_DAY = "(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])";
// gpt-4.1-2025-04-14, claude-x-20251001, gpt-4-0613, qwen4:latest
const VERSION = new RegExp(`(?:-20\\d\\d-\\d\\d-\\d\\d|-20\\d\\d${MONTH_DAY}|-${MONTH_DAY}|:latest)$`);

/** Splits off the versions of a model that is itself in the list. */
export function foldVersions(models: ProfileModel[]): { main: ProfileModel[]; versions: ProfileModel[] } {
  const ids = new Set(models.map((m) => m.id));
  const isVersion = (m: ProfileModel) => VERSION.test(m.id) && ids.has(m.id.replace(VERSION, ""));
  return { main: models.filter((m) => !isVersion(m)), versions: models.filter(isVersion) };
}

/** A model's name as listed: ":latest" says nothing unless the bare name is there too. */
export function modelName({ model, group }: ModelChoice): string {
  const name = model.display_name ?? model.id;
  const bare = name.replace(/:latest$/, "");
  return group.models.some((m) => m.id === bare) ? name : bare;
}

/** The key's name, with its provider when another key has the same name. */
export function keyLabel(group: KeyModelGroup, groups: KeyModelGroup[]): string {
  const shared = groups.some((g) => g !== group && g.key_name.toLowerCase() === group.key_name.toLowerCase());
  const provider = PROVIDER_LABELS[group.provider]?.short ?? group.provider;
  return shared ? `${group.key_name} · ${provider}` : group.key_name;
}

/**
 * The current model, then the ones the latest chats used. Models a key no
 * longer lists are left out.
 */
export function recentModels(
  groups: KeyModelGroup[],
  current: { model: string | null; keyId: string | null },
  workspaces: Pick<WorkspaceSummary, "last_active_at" | "profile_id" | "model_override" | "api_key_id_override" | "last_run_model">[],
  profiles: Pick<ProfileSummary, "id" | "model" | "api_key_id">[],
  limit = 5,
): ModelChoice[] {
  const used = [...workspaces]
    .sort((a, b) => b.last_active_at.localeCompare(a.last_active_at))
    .map((w) => {
      const profile = profiles.find((p) => p.id === w.profile_id);
      return {
        model: w.model_override ?? w.last_run_model ?? profile?.model ?? null,
        keyId: w.api_key_id_override ?? profile?.api_key_id ?? null,
      };
    });
  const found = new Map<string, ModelChoice>();
  for (const { model: id, keyId } of [current, ...used]) {
    if (found.size === limit) break;
    const group = groups.find((g) => g.key_id === keyId);
    const model = group?.models.find((m) => m.id === id);
    // "qwen4" and "qwen4:latest" are one model.
    const name = id?.replace(/:latest$/, "");
    if (group && model && !found.has(`${keyId}:${name}`)) found.set(`${keyId}:${name}`, { model, group });
  }
  return [...found.values()];
}

/**
 * Models matching every word, in their own name or their key's. Those whose
 * own name matches come first, and versions of a listed model last.
 */
export function searchModels(groups: KeyModelGroup[], query: string): ModelChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const find = (keyText: (g: KeyModelGroup) => string) => {
    const hits: (ModelChoice & { rank: number })[] = [];
    for (const group of groups) {
      const { main, versions } = foldVersions(group.models);
      const key = keyText(group).toLowerCase();
      [main, versions].forEach((models, version) => {
        for (const model of models) {
          const name = `${model.id} ${model.display_name ?? ""}`.toLowerCase();
          if (!words.every((w) => name.includes(w) || key.includes(w))) continue;
          hits.push({ model, group, rank: (words.every((w) => name.includes(w)) ? 0 : 2) + version });
        }
      });
    }
    return hits.sort((a, b) => a.rank - b.rank).map(({ model, group }) => ({ model, group }));
  };
  const hits = find((g) => g.key_name);
  // The provider only when names find nothing: any compatible gateway is an
  // "OpenAI" key, and would drown the real one.
  return hits.length > 0 ? hits : find((g) => `${g.key_name} ${PROVIDER_LABELS[g.provider]?.full ?? g.provider}`);
}
