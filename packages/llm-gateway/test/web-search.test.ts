import { describe, it, expect, vi, afterEach } from "vitest";
import http from "node:http";
import { createServer, type GatewayMode } from "../src/server.js";
import { SEARCH_STATUS_PATH, searchBackend, searchQueryOf } from "../src/web-search.js";

let server: http.Server | null = null;

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

async function start(mode: GatewayMode, target: string): Promise<number> {
  server = createServer({ mode, target, raw: mode === "passthrough", port: 0 });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return (server.address() as { port: number }).port;
}

function call(port: number, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers: { "content-type": "application/json", "x-api-key": "sk-test" } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const SEARCH_REQ = (tool: Record<string, unknown> = {}, stream = true) => ({
  model: "m",
  messages: [{ role: "user", content: [{ type: "text", text: "Perform a web search for the query: blue mugs" }] }],
  tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8, ...tool }],
  stream,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const RESULTS = { results: [
  { title: "Blue  mug", url: "https://shop.example/mug", content: "A blue\n mug" },
  { title: "Other", url: "https://other.example/x", content: "y" },
  { title: "Bad", url: "javascript:alert(1)", content: "z" },
] };

describe("searchBackend", () => {
  it("derives the search URL from the provider's root", () => {
    expect(searchBackend("openai", "https://gw.example/v1")).toEqual({ kind: "searxng", url: "https://gw.example/search" });
    expect(searchBackend("openai", "https://gw.example/llm/v1/")).toEqual({ kind: "searxng", url: "https://gw.example/llm/search" });
    expect(searchBackend("ollama", "https://ollama.com")).toEqual({ kind: "ollama", url: "https://ollama.com/api/web_search" });
    expect(searchBackend("codex", "https://chatgpt.com")).toBeNull();
  });
});

describe("searchQueryOf", () => {
  it("ignores ordinary turns, including a tool that is merely called web_search", () => {
    expect(searchQueryOf({ messages: [{ role: "user", content: "hi" }], tools: [{ name: "web_search", input_schema: {} }] })).toBeNull();
  });
  it("reads the query and the domain filters", () => {
    expect(searchQueryOf(SEARCH_REQ({ allowed_domains: ["a.example"] }))).toEqual({ query: "blue mugs", allowedDomains: ["a.example"], blockedDomains: [] });
  });
});

describe("answering WebSearch", () => {
  it("runs it on the connected endpoint and streams the results", async () => {
    const fetchSpy = vi.fn(async () => json(RESULTS));
    vi.stubGlobal("fetch", fetchSpy);
    const res = await call(await start("openai", "https://gw.example/v1"), "POST", "/v1/messages?beta=true", SEARCH_REQ());
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gw.example/search?q=blue+mugs&format=json");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(fetchSpy).toHaveBeenCalledTimes(1); // no model call
    expect(res.text).toContain('"type":"web_search_tool_result"');
    expect(res.text).toContain('"title":"Blue mug","url":"https://shop.example/mug"');
    expect(res.text).not.toContain("javascript:");
    expect(res.text).toContain('"web_search_requests":1');
    expect(res.text).toContain("event: message_stop");
  });

  it("uses Ollama's search API and honors the domain filters", async () => {
    const fetchSpy = vi.fn(async () => json(RESULTS));
    vi.stubGlobal("fetch", fetchSpy);
    const res = await call(await start("ollama", "https://ollama.com"), "POST", "/v1/messages", SEARCH_REQ({ blocked_domains: ["shop.example"] }, false));
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ollama.com/api/web_search");
    expect(JSON.parse(String(init.body))).toEqual({ query: "blue mugs", max_results: 10 });
    const urls = JSON.parse(res.text).content[1].content.map((r: { url: string }) => r.url);
    expect(urls).toEqual(["https://other.example/x"]);
  });

  it("reports a failed search as an error, never as results", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "nope" }, 429)));
    const res = await call(await start("openai", "https://gw.example/v1"), "POST", "/v1/messages", SEARCH_REQ({}, false));
    const body = JSON.parse(res.text);
    expect(body.content[1].content).toEqual({ type: "web_search_tool_result_error", error_code: "unavailable" });
    expect(body.content[2].text).toContain("HTTP 429");
  });

  it("says so when nothing was found", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [] })));
    const res = await call(await start("openai", "https://gw.example/v1"), "POST", "/v1/messages", SEARCH_REQ({}, false));
    expect(JSON.parse(res.text).content[2].text).toBe("The search returned no results.");
  });
});

describe("search status", () => {
  const status = async (mode: GatewayMode, target: string) => JSON.parse((await call(await start(mode, target), "GET", SEARCH_STATUS_PATH)).text).available;

  it("detects a SearXNG API without running a search", async () => {
    const fetchSpy = vi.fn(async () => json({ error: "No query" }, 400));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await status("openai", "https://gw.example/v1")).toBe(true);
    expect((fetchSpy.mock.calls[0] as unknown as [string])[0]).toBe("https://gw.example/search?format=json");
  });

  it("says no for an endpoint without one, and for providers that have none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>not found</html>", { status: 404 })));
    expect(await status("openai", "https://api.openai.com/v1")).toBe(false);
    expect(await status("codex", "")).toBe(false);
  });

  it("says yes for Ollama Cloud", async () => {
    expect(await status("ollama", "https://ollama.com")).toBe(true);
  });
});
