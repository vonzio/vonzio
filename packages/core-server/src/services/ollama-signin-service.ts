/**
 * Sign in with an Ollama account, as `ollama signin` does: the person opens a
 * page on ollama.com and clicks Connect, which pairs a key made here with their
 * account. Nothing calls back, so the dashboard polls. The key travels sealed in
 * `auth_id`, as for the Claude sign-in: no server-side state.
 */
import { connectUrl, publicKeyLine, whoami, disconnect, CONNECT_POLL_MS, CONNECT_TIMEOUT_MS } from "@amenophis1er/byok/core/auth";
import { decrypt, encrypt } from "../auth/crypto.js";
import { devicePair, isDeviceKey, newDeviceKey } from "../lib/ollama-device-key.js";

/** byok takes the time limit through the fetch it is given. */
const options = { fetch: (url: string | URL | Request, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }) };

export async function startSignIn(userId: string, encryptionKey: string, now = Date.now()): Promise<{ auth_id: string; verify_url: string; interval_sec: number }> {
  const credential = await newDeviceKey();
  const sealed = encrypt(JSON.stringify({ k: credential, u: userId, t: now }), encryptionKey);
  return {
    auth_id: Buffer.from(sealed).toString("base64url"),
    verify_url: connectUrl("vonzio", await publicKeyLine(await devicePair(credential))),
    interval_sec: CONNECT_POLL_MS / 1000,
  };
}

/** The paired account and its credential, or null while the person hasn't connected yet. */
export async function pollSignIn(authId: string, userId: string, encryptionKey: string, now = Date.now()): Promise<{ credential: string; account: string } | null> {
  let state: { k?: string; u?: string; t?: number };
  try {
    state = JSON.parse(decrypt(Buffer.from(authId, "base64url").toString("utf8"), encryptionKey)) as typeof state;
  } catch {
    throw new Error("sign-in token invalid — start again");
  }
  if (!state.k || state.u !== userId || !state.t || now - state.t > CONNECT_TIMEOUT_MS) throw new Error("sign-in expired — start again");
  // Unreachable just now is not a no: the next poll asks again.
  const account = await whoami(await devicePair(state.k), options).catch(() => null);
  return account && { credential: state.k, account: account.name };
}

/** Un-pair a removed connection from the account. Best effort. */
export async function signOut(credential: string | null | undefined): Promise<void> {
  if (!credential || !isDeviceKey(credential)) return;
  try {
    await disconnect(await devicePair(credential), options);
  } catch { /* removed here either way */ }
}
