/**
 * Signs requests for an Ollama account sign-in, whose credential is a key pair
 * and not a Bearer key. The format is written by
 * packages/core-server/src/lib/ollama-device-key.ts.
 */
import { signRequest } from "@amenophis1er/byok/core/auth";

const PREFIX = "ollama-device-key:";

/** Auth headers for one request to Ollama, for an API key or a device key. May add to `url`. */
export async function ollamaAuth(credential: string, method: string, url: URL): Promise<Record<string, string>> {
  if (!credential.startsWith(PREFIX)) return { authorization: `Bearer ${credential}` };
  const [priv, pub] = credential.slice(PREFIX.length).split(".");
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.importKey("pkcs8", Buffer.from(priv ?? "", "base64"), { name: "Ed25519" }, false, ["sign"]),
    crypto.subtle.importKey("raw", Buffer.from(pub ?? "", "base64"), { name: "Ed25519" }, true, ["verify"]),
  ]);
  const { Authorization } = await signRequest({ privateKey, publicKey }, method, url);
  return { authorization: Authorization! };
}
