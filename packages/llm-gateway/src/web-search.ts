/**
 * The SDK's WebSearch tool, for providers that don't run searches themselves.
 *
 * WebSearch sends a /v1/messages request carrying Anthropic's `web_search_*`
 * server tool and expects the provider to run the search. No other provider
 * does: the tool is dropped or ignored, and the model either returns nothing
 * or makes results up. So the gateway answers those requests itself, from the
 * search service the provider offers for the same key:
 *
 * - `ollama`: POST {origin}/api/web_search
 * - `openai`: GET {root}/search?q=…&format=json, the SearXNG JSON API, when
 *   the connected endpoint serves it (some self-hosted gateways do)
 *
 * The other modes have none. The agent runner asks SEARCH_STATUS_PATH before
 * a turn and doesn't offer WebSearch when the answer is no.
 */
import type http from "node:http";
import type { AnthropicRequest } from "./translate.js";
import { ollamaAuth } from "./ollama-device-key.js";
import { frame, newMessageId } from "./sse.js";

export const SEARCH_STATUS_PATH = "/internal/web-search";

const MAX_RESULTS = 8;
const MAX_SNIPPET = 500;
const SEARCH_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 4_000;
const UNAVAILABLE_TTL_MS = 5 * 60_000;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchQuery {
  query: string;
  allowedDomains: string[];
  blockedDomains: string[];
}

/** Where searches go for a mode, or null when the provider has no search. */
export type SearchBackend = { kind: "ollama" | "searxng"; url: string };

export function searchBackend(mode: string, target: string): SearchBackend | null {
  const root = target.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (!root) return null;
  if (mode === "ollama") return { kind: "ollama", url: `${root}/api/web_search` };
  if (mode === "openai") return { kind: "searxng", url: `${root}/search` };
  return null;
}

/** The search a request asks for, or null when it isn't a WebSearch call. */
export function searchQueryOf(body: AnthropicRequest): SearchQuery | null {
  const tool = (body.tools ?? []).find((t) => typeof t?.type === "string" && t.type.startsWith("web_search_"));
  if (!tool) return null;
  const last = [...(body.messages ?? [])].reverse().find((m) => m?.role === "user");
  const text = typeof last?.content === "string"
    ? last.content
    : (last?.content ?? []).filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n");
  const query = text.replace(/^\s*Perform a web search for the query:\s*/i, "").trim();
  if (!query) return null;
  const domains = (v: unknown) => (Array.isArray(v) ? v.filter((d): d is string => typeof d === "string" && !!d) : []);
  return { query, allowedDomains: domains(tool.allowed_domains), blockedDomains: domains(tool.blocked_domains) };
}

function onDomain(url: string, domain: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  const d = domain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\*?\./, "");
  return host === d || host.endsWith(`.${d}`);
}

/** Search engines return snippets with markup and odd spacing. */
function clean(text: unknown, max: number): string {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export async function runSearch(backend: SearchBackend, credential: string, q: SearchQuery): Promise<SearchResult[]> {
  const query = q.allowedDomains.length
    ? `${q.query} ${q.allowedDomains.map((d) => `site:${d}`).join(" OR ")}`
    : q.query;
  const url = new URL(backend.url);
  const headers: Record<string, string> = {
    ...(backend.kind === "ollama" ? await ollamaAuth(credential, "POST", url) : { authorization: `Bearer ${credential}` }),
    accept: "application/json",
  };
  const signal = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const res = backend.kind === "ollama"
    ? await fetch(url.href, {
        method: "POST", signal,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ query, max_results: 10 }),
      })
    : await fetch(`${backend.url}?${new URLSearchParams({ q: query, format: "json" })}`, { headers, signal });
  if (!res.ok) throw new Error(`search service answered HTTP ${res.status}`);
  const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
  if (!Array.isArray(json.results)) throw new Error("search service sent no result list");
  return json.results
    .filter((r) => typeof r?.url === "string" && /^https?:\/\//.test(r.url))
    .map((r) => ({ title: clean(r.title, 200) || String(r.url), url: String(r.url), snippet: clean(r.content, MAX_SNIPPET) }))
    .filter((r) => !q.allowedDomains.length || q.allowedDomains.some((d) => onDomain(r.url, d)))
    .filter((r) => !q.blockedDomains.some((d) => onDomain(r.url, d)))
    .slice(0, MAX_RESULTS);
}

/** Answers "can this provider search?" once per daemon; a no is rechecked later. */
export class SearchProbe {
  private known: { available: boolean; at: number } | null = null;

  constructor(private backend: SearchBackend | null) {}

  async available(credential: string): Promise<boolean> {
    if (!this.backend) return false;
    // Ollama documents its search API; there is nothing to discover.
    if (this.backend.kind === "ollama") return true;
    if (this.known && (this.known.available || Date.now() - this.known.at < UNAVAILABLE_TTL_MS)) return this.known.available;
    try {
      // No query: a SearXNG API refuses with a JSON "No query" error, without
      // running (or billing) a search. Anything else isn't one.
      const res = await fetch(`${this.backend.url}?format=json`, {
        headers: { authorization: `Bearer ${credential}`, accept: "application/json" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const json = (await res.json().catch(() => null)) as { error?: unknown; results?: unknown } | null;
      const available = (res.status === 400 && /no query/i.test(String(json?.error ?? "")))
        || (res.ok && Array.isArray(json?.results));
      this.known = { available, at: Date.now() };
      return available;
    } catch {
      return false; // unreachable: say no now, ask again next turn
    }
  }
}

function resultText(results: SearchResult[]): string {
  if (results.length === 0) return "The search returned no results.";
  return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n\n");
}

/** Write the outcome the way Anthropic's API reports a server-side search. */
function writeOutcome(res: http.ServerResponse, body: AnthropicRequest, query: string, outcome: SearchResult[] | Error): void {
  const id = `srvtoolu_${newMessageId().slice(4)}`;
  const failed = outcome instanceof Error;
  const content: Array<Record<string, unknown>> = [
    { type: "server_tool_use", id, name: "web_search", input: { query } },
    {
      type: "web_search_tool_result",
      tool_use_id: id,
      content: failed
        ? { type: "web_search_tool_result_error", error_code: "unavailable" }
        : outcome.map((r) => ({ type: "web_search_result", title: r.title, url: r.url, encrypted_content: "", page_age: null })),
    },
    { type: "text", text: failed ? `The search failed: ${outcome.message}. No results were returned.` : resultText(outcome) },
  ];
  const usage = { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: failed ? 0 : 1 } };
  const message = {
    id: newMessageId(), type: "message", role: "assistant", model: body.model ?? "",
    stop_sequence: null,
  };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...message, content, stop_reason: "end_turn", usage }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (type: string, data: Record<string, unknown>) => res.write(frame(type, { type, ...data }));
  send("message_start", { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  content.forEach((block, index) => {
    if (block.type === "text") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
    } else if (block.type === "server_tool_use") {
      send("content_block_start", { index, content_block: { ...block, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    } else {
      send("content_block_start", { index, content_block: block });
    }
    send("content_block_stop", { index });
  });
  send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
  send("message_stop", {});
  res.end();
}

/** Run the search a request asked for and answer it. */
export async function answerSearch(
  res: http.ServerResponse,
  body: AnthropicRequest,
  q: SearchQuery,
  backend: SearchBackend | null,
  credential: string,
): Promise<void> {
  let outcome: SearchResult[] | Error;
  try {
    if (!backend) throw new Error("this provider has no web search");
    outcome = await runSearch(backend, credential, q);
  } catch (e) {
    outcome = e instanceof Error ? e : new Error(String(e));
    console.log(`[llm-gateway] web search failed: ${outcome.message}`);
  }
  if (!res.destroyed) writeOutcome(res, body, q.query, outcome);
}
