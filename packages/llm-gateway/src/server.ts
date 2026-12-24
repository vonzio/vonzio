/**
 * llm-gateway: the Claude Agent SDK's Anthropic Messages calls, served by the
 * provider the user connected. See README.md for the modes and env.
 */
import http from "node:http";
import { credentialOf, handleByok, type ByokModeOptions } from "./byok-handler.js";
import { handlePassthrough } from "./passthrough.js";
import { SEARCH_STATUS_PATH, SearchProbe, searchBackend } from "./web-search.js";

export type GatewayMode = "openai" | "codex" | "opencode" | "ollama" | "passthrough";

export interface GatewayConfig {
  mode: GatewayMode;
  target: string;
  raw: boolean;
  port: number;
  codexAccountId?: string;
  opencodeOrgId?: string;
}

const DEFAULT_TARGET: Record<GatewayMode, string> = {
  openai: "https://api.openai.com/v1",
  codex: "",
  opencode: "https://opencode.ai/inference/v1",
  ollama: "https://ollama.com",
  passthrough: "https://api.anthropic.com",
};

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const mode = (env.LLM_GATEWAY_MODE || "openai") as GatewayMode;
  if (!(mode in DEFAULT_TARGET)) {
    throw new Error(`LLM_GATEWAY_MODE '${mode}' is not one of openai, codex, opencode, ollama, passthrough`);
  }
  return {
    mode,
    target: env.LLM_GATEWAY_TARGET_URL || DEFAULT_TARGET[mode],
    raw: env.LLM_GATEWAY_PASSTHROUGH_RAW === "1",
    port: parseInt(env.LLM_GATEWAY_PORT || "11434", 10),
    codexAccountId: env.CODEX_ACCOUNT_ID || undefined,
    opencodeOrgId: env.OPENCODE_ORG_ID || undefined,
  };
}

export function createServer(config: GatewayConfig): http.Server {
  const byok: ByokModeOptions | null = config.mode === "openai" || config.mode === "codex" || config.mode === "opencode"
    ? { mode: config.mode, target: config.target, codexAccountId: config.codexAccountId, opencodeOrgId: config.opencodeOrgId }
    : null;
  // Native Anthropic (passthrough) runs its own searches.
  const search = searchBackend(config.mode, config.target);
  const probe = new SearchProbe(search);
  return http.createServer((req, res) => {
    if (req.url === SEARCH_STATUS_PATH && config.mode !== "passthrough") {
      void probe.available(credentialOf(req)).then((available) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ available }));
      });
      return;
    }
    const run = byok
      ? handleByok(req, res, byok, search)
      : Promise.resolve(handlePassthrough(req, res, { target: config.target, raw: config.raw && config.mode === "passthrough", ...(config.mode === "ollama" ? { search } : {}) }));
    run.catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message } }));
    });
  });
}
