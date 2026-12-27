/** Which API each provider is called in, and how an Ollama sign-in is sent. */
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type GatewayMode } from "../src/server.js";

let server: http.Server | null = null;
afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

/** One message through a gateway of its own. */
async function ask(mode: GatewayMode, target: string, key: string) {
  server = createServer({ mode, target, raw: false, port: 0 });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/v1/messages", method: "POST", headers: { "content-type": "application/json", "x-api-key": key } }, (res) => { res.resume(); res.on("end", resolve); });
    req.on("error", reject);
    req.end(JSON.stringify({ model: "m", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }));
  });
}

describe("the API each provider is called in", () => {
  it.each([
    ["https://api.openai.com/v1", "https://api.openai.com/v1/chat/completions"],
    ["https://api.x.ai/v1", "https://api.x.ai/v1/responses"],
    ["https://api.deepseek.com/v1", "https://api.deepseek.com/responses"],
    ["https://generativelanguage.googleapis.com/v1beta/openai", "https://generativelanguage.googleapis.com/v1beta/interactions"],
    ["https://api.groq.com/openai/v1", "https://api.groq.com/openai/v1/chat/completions"],
    ["http://192.168.1.20:11434/v1", "http://192.168.1.20:11434/v1/chat/completions"],
  ])("%s", async (target, expected) => {
    const upstream = vi.fn(async (_url: string | URL | Request) => new Response("{}", { status: 400, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", upstream);
    await ask("openai", target, "k");
    expect(String(upstream.mock.calls[0][0]).split("?")[0]).toBe(expected);
  });
});

describe("an Ollama account sign-in", () => {
  /** What reaches Ollama for one message, on a stand-in for ollama.com. */
  async function received(key: string) {
    const got: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
    const ollama = http.createServer((req, res) => { got.push({ url: req.url!, headers: req.headers }); req.resume(); res.end("{}"); });
    await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
    try {
      await ask("ollama", `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, key);
    } finally {
      await new Promise<void>((r) => ollama.close(() => r()));
    }
    return got[0];
  }

  it("is signed, and its private key is never sent", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = async (format: "pkcs8" | "raw", k: CryptoKey) => Buffer.from(await crypto.subtle.exportKey(format, k)).toString("base64");
    const priv = await b64("pkcs8", pair.privateKey);
    const { url, headers } = await received(`ollama-device-key:${priv}.${await b64("raw", pair.publicKey)}`);
    expect(url).toMatch(/^\/v1\/messages\?ts=\d+$/);
    const [, signature] = headers.authorization!.split(":");
    expect(await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, Buffer.from(signature, "base64"), Buffer.from(`POST,${url}`))).toBe(true);
    expect(JSON.stringify([url, headers])).not.toContain(priv);
    expect(headers).not.toHaveProperty("x-api-key");
  });

  it("leaves an API key as it was", async () => {
    const { url, headers } = await received("k");
    expect(url).toBe("/v1/messages");
    expect(headers.authorization).toBe("Bearer k");
  });
});
