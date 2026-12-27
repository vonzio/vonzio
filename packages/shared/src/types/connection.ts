import { PROVIDER_CATALOG, type ProfileProvider } from "./profile.js";

/** How a connection is made: with a plan the person has, a key, or a server of their own. */
export type ConnectionGroup = "plan" | "key" | "own";

/** One entry of the provider list in setup and in Settings → Connections. */
export interface ConnectionOption {
  id: string;
  label: string;
  group: ConnectionGroup;
  /** The `provider` stored with the key. */
  provider: ProfileProvider;
  /** Default name of a new connection. */
  name: string;
  /** API root stored with the key. A `{placeholder}` is filled in from `fields`. */
  baseUrl?: string;
  fields?: ReadonlyArray<{ name: string; label: string }>;
  /** Page where a key is created. */
  keyUrl?: string;
  placeholder?: string;
  entitlement?: string;
  warning?: string;
}

export const CONNECTION_GROUPS: ReadonlyArray<{ id: ConnectionGroup; label: string }> = [
  { id: "plan", label: "Sign in with a subscription" },
  { id: "key", label: "Use an API key" },
  { id: "own", label: "Run it yourself" },
];

const of = (provider: ProfileProvider) => PROVIDER_CATALOG.find((p) => p.provider === provider);
const key = (id: string, label: string, baseUrl: string, keyUrl: string, fields?: ConnectionOption["fields"]): ConnectionOption =>
  ({ id, label, group: "key", provider: "openai", name: label, baseUrl, keyUrl, ...(fields ? { fields } : {}) });

const ACCOUNT = { name: "account_id", label: "Account ID" };

/**
 * Every provider a person can connect, common ones first. The addresses are
 * byok's presets (a core-server test keeps the two in step), so each provider
 * is spoken to in the protocol byok knows for it.
 */
export const CONNECTION_OPTIONS: readonly ConnectionOption[] = [
  { id: "claude", label: "Claude Pro/Max", group: "plan", provider: "claude_subscription", name: "Claude (Pro/Max)", warning: of("claude_subscription")?.warning, entitlement: of("claude_subscription")?.entitlement },
  { id: "chatgpt", label: "ChatGPT Plus/Pro", group: "plan", provider: "openai_subscription", name: "ChatGPT (Plus/Pro)", entitlement: of("openai_subscription")?.entitlement },
  { id: "ollama-account", label: "Ollama Cloud", group: "plan", provider: "ollama", name: "Ollama Cloud" },
  { id: "opencode", label: "OpenCode", group: "plan", provider: "opencode", name: "OpenCode", entitlement: of("opencode")?.entitlement },

  { id: "anthropic", label: "Anthropic", group: "key", provider: "api_key", name: "Anthropic", keyUrl: "https://console.anthropic.com/settings/keys", placeholder: "sk-ant-…" },
  { id: "openai", label: "OpenAI", group: "key", provider: "openai", name: "OpenAI", keyUrl: "https://platform.openai.com/api-keys", placeholder: "sk-…" },
  key("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "https://aistudio.google.com/apikey"),
  key("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "https://openrouter.ai/settings/keys"),
  key("xai", "xAI", "https://api.x.ai/v1", "https://console.x.ai"),
  key("mistral", "Mistral", "https://api.mistral.ai/v1", "https://console.mistral.ai/api-keys"),
  key("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "https://platform.deepseek.com/api_keys"),
  key("groq", "Groq", "https://api.groq.com/openai/v1", "https://console.groq.com/keys"),
  key("meta", "Meta", "https://api.meta.ai/v1", "https://dev.meta.ai/"),
  { id: "ollama-cloud", label: "Ollama Cloud", group: "key", provider: "ollama", name: "Ollama Cloud", keyUrl: "https://ollama.com/settings/keys" },
  key("together", "Together AI", "https://api.together.xyz/v1", "https://api.together.ai/settings/api-keys"),
  key("fireworks", "Fireworks AI", "https://api.fireworks.ai/inference/v1", "https://app.fireworks.ai/settings/users/api-keys"),
  key("cerebras", "Cerebras", "https://api.cerebras.ai/v1", "https://cloud.cerebras.ai"),
  key("vercel-ai-gateway", "Vercel AI Gateway", "https://ai-gateway.vercel.sh/v1", "https://vercel.com/dashboard"),
  key("cloudflare-workers-ai", "Cloudflare Workers AI", "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1", "https://dash.cloudflare.com/profile/api-tokens", [ACCOUNT]),
  key("cloudflare-ai-gateway", "Cloudflare AI Gateway", "https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/compat", "https://dash.cloudflare.com/profile/api-tokens", [ACCOUNT, { name: "gateway_id", label: "Gateway ID" }]),

  { id: "ollama-local", label: "Ollama on my own machine", group: "own", provider: "openai", name: "Ollama", placeholder: "http://host.docker.internal:11434" },
  { id: "custom", label: "Other OpenAI-compatible server", group: "own", provider: "openai", name: "My server", placeholder: "https://llm.example.com/v1" },
];

/** The API root of an option with its placeholders filled in. */
export function connectionBaseUrl(option: ConnectionOption, values: Record<string, string>): string | undefined {
  return option.baseUrl?.replace(/\{([a-z_]+)\}/g, (_, name: string) => encodeURIComponent((values[name] ?? "").trim()));
}

/** What the default agent runs on, and the models last used with each connection. */
export interface ConnectionsState {
  agent: { id: string; name: string } | null;
  /** Key of the connection in use, or null. */
  in_use: string | null;
  models: Record<string, { model: string | null; small_model: string | null }>;
}
