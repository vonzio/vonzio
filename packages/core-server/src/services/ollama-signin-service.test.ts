import { createPublicKey, verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decrypt } from "../auth/crypto.js";
import { isDeviceKey, ollamaAuth } from "../lib/ollama-device-key.js";
import { connectionFor } from "./byok-connection.js";
import { pollSignIn, startSignIn } from "./ollama-signin-service.js";

const KEY = "a]3Kf9$mPqR7vXw2LnB5tYhJ8cDgE0sU";
afterEach(() => vi.unstubAllGlobals());

const answer = (status: number, body: unknown) => {
  const spy = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", spy);
  return spy;
};

describe("Ollama sign-in", () => {
  it("opens ollama.com, waits, then returns a credential that signs requests", async () => {
    const s = await startSignIn("u", KEY);
    expect(new URL(s.verify_url).hostname).toBe("ollama.com");
    expect(s.verify_url).toContain("vonzio");
    // Not paired yet: ollama.com answers 200 with an empty user.
    answer(200, { ID: "00000000-0000-0000-0000-000000000000", Name: "" });
    expect(await pollSignIn(s.auth_id, "u", KEY)).toBeNull();
    answer(200, { ID: "7b0c", Name: "amen" });
    const paired = (await pollSignIn(s.auth_id, "u", KEY))!;
    expect(paired.account).toBe("amen");
    expect(isDeviceKey(paired.credential)).toBe(true);

    const url = new URL("https://ollama.com/api/show");
    const { Authorization } = await ollamaAuth(paired.credential, "POST", url);
    expect(url.searchParams.get("ts")).toMatch(/^\d+$/);
    const [wire, sig] = Authorization.split(":");
    // The SSH wire form ends in the raw 32-byte key.
    const raw = Buffer.from(wire, "base64").subarray(-32);
    const pub = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });
    expect(verify(null, Buffer.from(`POST,${url.pathname}${url.search}`), pub, Buffer.from(sig, "base64"))).toBe(true);
    expect(typeof connectionFor({ provider: "ollama", api_key: paired.credential })!.credential).toBe("function");
  });

  it("refuses another user's, an old or a made-up attempt", async () => {
    const s = await startSignIn("u", KEY, 1000);
    await expect(pollSignIn(s.auth_id, "v", KEY, 2000)).rejects.toThrow(/start again/);
    await expect(pollSignIn(s.auth_id, "u", KEY, 1000 + 16 * 60_000)).rejects.toThrow(/expired/);
    await expect(pollSignIn("nope", "u", KEY)).rejects.toThrow(/invalid/);
    // The private key never leaves the server in the clear.
    expect(decrypt(Buffer.from(s.auth_id, "base64url").toString("utf8"), KEY)).toContain("ollama-device-key:");
    expect(Buffer.from(s.auth_id, "base64url").toString("utf8")).not.toContain("ollama-device-key");
  });
});
