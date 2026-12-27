import { AddConnection } from "../connections/AddConnection.js";
import { Button } from "../../brand/components.js";
import { fetchConnections, fetchUserAnthropicKeys, putConnectionInUse, type UserAnthropicKey } from "../../api/client.js";
import type { OnboardingStepProps } from "../../registry/index.js";

/**
 * Dialog for a user who has an agent but no connection (an invited user, or
 * one who skipped setup): the form of Settings → Connections. The server gives
 * the first one to the default agent.
 */
export function AddFirstApiKey({ onNext, onSkip }: OnboardingStepProps) {
  const added = async (key?: UserAnthropicKey) => {
    // Another of the user's agents may have a key already: then the server
    // leaves the default one alone.
    try {
      if (key && !(await fetchConnections()).in_use) await putConnectionInUse({ key_id: key.id });
    } catch { /* it is saved; Settings → Connections can put it to use */ }
    // Open pages (the chat page) read their agents again.
    window.dispatchEvent(new Event("vonzio:profiles:changed"));
    onNext();
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <div style={{ fontSize: 18, fontWeight: 600, color: "var(--vz-ink)" }}>Connect a model</div>
        <div style={{ fontSize: 14, color: "var(--vz-muted)", marginTop: 4 }}>Use a subscription you already have, an API key, or your own server.</div>
      </div>
      <div className="cx"><AddConnection onAdded={added} /></div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button variant="ghost" onClick={onSkip}>Skip for now</Button>
      </div>
    </div>
  );
}

/** Predicate: returns true when the user has zero API keys. Memoizes
 *  the result for 30s so navigation between routes doesn't pound the
 *  endpoint. Failures bias toward "no keys" — better to occasionally
 *  show the modal to a user who has keys than to silently leave a
 *  brand-new user stuck behind an opaque error. */
let cached: { at: number; value: boolean } | null = null;
const TTL_MS = 30_000;
export async function hasNoApiKeysPredicate(): Promise<boolean> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  try {
    const keys = await fetchUserAnthropicKeys();
    const value = keys.length === 0;
    cached = { at: Date.now(), value };
    return value;
  } catch {
    return true;
  }
}
