/**
 * The credential of an Ollama account sign-in: an Ed25519 key pair whose public
 * half the person paired with their account. Every request is signed with it.
 * Stored (encrypted) in the same column as an API key, told apart by its
 * prefix. packages/llm-gateway/src/ollama-device-key.ts reads the same format.
 */
import { signRequest } from "@amenophis1er/byok/core/auth";
import type { Authorizer } from "@amenophis1er/byok/core";

const PREFIX = "ollama-device-key:";

export const isDeviceKey = (credential: string): boolean => credential.startsWith(PREFIX);

export async function newDeviceKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const [priv, pub] = await Promise.all([crypto.subtle.exportKey("pkcs8", pair.privateKey), crypto.subtle.exportKey("raw", pair.publicKey)]);
  return `${PREFIX}${Buffer.from(priv).toString("base64")}.${Buffer.from(pub).toString("base64")}`;
}

export async function devicePair(credential: string): Promise<CryptoKeyPair> {
  const [priv, pub] = credential.slice(PREFIX.length).split(".");
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.importKey("pkcs8", Buffer.from(priv ?? "", "base64"), { name: "Ed25519" }, false, ["sign"]),
    crypto.subtle.importKey("raw", Buffer.from(pub ?? "", "base64"), { name: "Ed25519" }, true, ["verify"]),
  ]);
  return { privateKey, publicKey };
}

/** Signs requests with a device key; adds the timestamp to `url`. */
export function deviceSigner(credential: string): Authorizer {
  let pair: Promise<CryptoKeyPair> | undefined;
  return async (method, url) => signRequest(await (pair ??= devicePair(credential)), method, url);
}

/** Auth headers for one request to Ollama, for an API key or a device key. May add to `url`. */
export async function ollamaAuth(credential: string, method: string, url: URL): Promise<Record<string, string>> {
  return isDeviceKey(credential) ? deviceSigner(credential)(method, url) : { Authorization: `Bearer ${credential}` };
}
