/** What the connection list and its add form decide, apart from how they look. */
import { CONNECTION_OPTIONS, connectionBaseUrl, providerInfoByProvider, type ConnectionOption, type ProfileProvider } from "@vonzio/shared";
import type { ProfileModel, UserAnthropicKey } from "../api/client.js";
import { foldVersions } from "./model-list.js";

export const connectionOption = (id: string): ConnectionOption => CONNECTION_OPTIONS.find((o) => o.id === id) ?? CONNECTION_OPTIONS[0];

/** A field of the add form. */
export interface AddField {
  name: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  optional?: boolean;
}

export function addFields(option: ConnectionOption): AddField[] {
  if (option.group === "plan") return [];
  if (option.group === "own") {
    return [
      { name: "address", label: "Address", placeholder: option.placeholder ?? "" },
      ...(option.id === "custom" ? [{ name: "key", label: "API key (optional)", placeholder: "Leave empty if it has none", secret: true, optional: true }] : []),
    ];
  }
  return [
    ...(option.fields ?? []).map((f) => ({ ...f, placeholder: "Paste it here" })),
    { name: "key", label: "API key", placeholder: option.placeholder ?? "Paste your key", secret: true },
  ];
}

export interface NewConnection {
  name: string;
  provider: ProfileProvider;
  api_key?: string;
  base_url?: string;
}

/** The connection to save, or what is wrong with the form. */
export function newConnection(option: ConnectionOption, values: Record<string, string>): { body: NewConnection } | { error: string } {
  const missing = addFields(option).find((f) => !f.optional && !values[f.name]?.trim());
  if (missing) return { error: `${missing.label} is missing.` };
  const key = values.key?.trim();
  if (key && /[^\x21-\x7e]/.test(key)) return { error: "The key has a character that doesn't belong in it. Copy it again from the source." };
  let base = connectionBaseUrl(option, values);
  if (option.group === "own") {
    const address = values.address.trim();
    base = /^https?:\/\//i.test(address) ? address : `http://${address}`;
    if (!URL.canParse(base)) return { error: "This address isn't valid." };
  }
  return { body: { name: option.name, provider: option.provider, ...(key ? { api_key: key } : {}), ...(base ? { base_url: base } : {}) } };
}

const bare = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/** The provider of a stored key, for people to read. */
export function providerName(key: Pick<UserAnthropicKey, "provider" | "base_url">): string {
  if (key.provider !== "openai") return providerInfoByProvider(key.provider as ProfileProvider).label;
  if (!key.base_url) return "OpenAI";
  const url = bare(key.base_url);
  const known = CONNECTION_OPTIONS.find((o) => {
    if (!o.baseUrl) return false;
    const pattern = bare(o.baseUrl).replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[a-z_]+\}/g, "[^/]+");
    return new RegExp(`^${pattern}$`).test(url) || url === bare(o.baseUrl).replace(/\/v1$/, "");
  });
  return known?.label ?? "OpenAI-compatible server";
}

/** One line per model: dated copies and ":latest" twins are left out, except the one chosen. */
export function modelOptions(models: ProfileModel[], chosen: string | null): Array<{ value: string; label: string }> {
  const { main } = foldVersions(models);
  const listed = main.map((m) => ({ value: m.id, label: modelLabel(m.id, models) }));
  if (chosen && !listed.some((o) => o.value === chosen)) listed.unshift({ value: chosen, label: modelLabel(chosen, models) });
  return listed;
}

export function modelLabel(id: string, models: ProfileModel[] | undefined): string {
  const name = models?.find((m) => m.id === id)?.display_name || id;
  const short = name.replace(/:latest$/, "");
  return models?.some((m) => m.id === short) ? name : short;
}

/** Which connection takes over when the one in use is removed: one's own first. */
export function nextInUse(keys: UserAnthropicKey[], removedId: string, userId: string): UserAnthropicKey | undefined {
  const left = keys.filter((k) => k.id !== removedId);
  return left.find((k) => k.user_id === userId)
    // An admin also sees other people's keys: those are not for picking unasked.
    ?? left.find((k) => !k.user_id || k.allowed_user_ids.includes(userId));
}
