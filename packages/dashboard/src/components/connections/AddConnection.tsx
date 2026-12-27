import { useState, type FormEvent } from "react";
import { CONNECTION_GROUPS, CONNECTION_OPTIONS } from "@vonzio/shared";
import { Button } from "../../brand/components.js";
import { createUserAnthropicKey, type UserAnthropicKey } from "../../api/client.js";
import { addFields, connectionOption, newConnection } from "../../lib/connections.js";
import { useEntitlements } from "../../registry/index.js";
import { useChatGptSignIn, ChatGptSignInPanel } from "../ChatGptSignIn.js";
import { useClaudeSignIn, ClaudeSignInPanel } from "../ClaudeSignIn.js";
import { useOllamaSignIn, OllamaSignInPanel } from "../OllamaSignIn.js";
import { useOpencodeSignIn, OpencodeSignInPanel } from "../OpencodeSignIn.js";
import "./connections.css";

const PLANS: Record<string, { short: string; site: string }> = {
  claude: { short: "Claude", site: "claude.ai" },
  chatgpt: { short: "ChatGPT", site: "chatgpt.com" },
  "ollama-account": { short: "Ollama", site: "ollama.com" },
  opencode: { short: "OpenCode", site: "opencode.ai" },
};
/** A Claude token made in a terminal, for people who can't use the browser sign-in. */
const TOKEN_FIELD = { name: "key", label: "Claude token", placeholder: "sk-ant-oat01-…", secret: true };

/** Pick a provider and fill in only what it needs. Used in setup, in Settings
 *  and in the first-connection dialog. */
export function AddConnection({ title, onAdded, onCancel }: {
  title?: string;
  /** The form stays busy until it settles. */
  onAdded: (key?: UserAnthropicKey) => void | Promise<unknown>;
  onCancel?: () => void;
}) {
  const entitlements = useEntitlements();
  const options = CONNECTION_OPTIONS.filter((o) => !o.entitlement || entitlements.includes(o.entitlement));
  const [id, setId] = useState(options[0].id);
  const option = connectionOption(id);
  const [values, setValues] = useState<Record<string, string>>({});
  const [pasteToken, setPasteToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The check on saving failed for a server of one's own: some answer chats
  // but can't list their models, so it can be saved all the same.
  const [refused, setRefused] = useState(false);

  const claude = useClaudeSignIn(onAdded);
  const chatgpt = useChatGptSignIn(onAdded);
  const ollama = useOllamaSignIn(onAdded);
  const opencode = useOpencodeSignIn(onAdded);
  const flows = { claude, chatgpt, "ollama-account": ollama, opencode };
  const flow = pasteToken ? undefined : flows[id as keyof typeof flows];
  const fields = pasteToken ? [TOKEN_FIELD] : addFields(option);

  const reset = () => {
    for (const f of Object.values(flows)) f.cancel();
    setValues({}); setError(""); setRefused(false); setPasteToken(false);
  };

  const save = async (check: boolean) => {
    const made = newConnection(option, values);
    if ("error" in made) { setError(made.error); return; }
    if (pasteToken && !values.key?.trim()) { setError("Claude token is missing."); return; }
    setSaving(true); setError(""); setRefused(false);
    try {
      await onAdded(await createUserAnthropicKey(check ? made.body : { ...made.body, unchecked: true }));
    } catch (e) {
      const message = e instanceof Error ? e.message : "This connection could not be saved.";
      setError(message);
      // Not for an address the operator has to allow first.
      setRefused(check && option.group === "own" && !message.includes("MODEL_SERVER_ALLOWLIST"));
    } finally {
      setSaving(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (flow) flow.start(); else void save(true);
  };

  const plan = PLANS[id];
  const running = !!flow && ["starting", "waiting", "completing", "created"].includes(flow.status);
  return (
    <form className="cx-add" onSubmit={submit} noValidate>
      {title && <h2>{title}</h2>}
      <label className="cx-field">
        <span>Provider</span>
        <select className="vz-input" value={id} disabled={saving} onChange={(e) => { reset(); setId(e.target.value); }}>
          {CONNECTION_GROUPS.filter((g) => options.some((o) => o.group === g.id)).map((g) => (
            <optgroup key={g.id} label={g.label}>
              {options.filter((o) => o.group === g.id).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      {fields.map((f) => (
        <label className="cx-field" key={f.name}>
          <span>{f.label}</span>
          <input
            className="vz-input"
            type={f.secret ? "password" : "text"}
            inputMode={f.name === "address" ? "url" : undefined}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            placeholder={f.placeholder}
            value={values[f.name] ?? ""}
            onChange={(e) => { setValues({ ...values, [f.name]: e.target.value }); setError(""); setRefused(false); }}
          />
        </label>
      ))}
      <p className="cx-help">
        {pasteToken ? <>Run <code>claude setup-token</code> in a terminal and paste what it prints.</>
          : plan ? <>Opens {plan.site} to approve access with your account.{option.warning && ` ${option.warning}`}</>
          : option.group === "own" ? "Your vonzio server must be able to reach this address."
          : option.keyUrl && <>Create a key at <a href={option.keyUrl} target="_blank" rel="noopener noreferrer">{new URL(option.keyUrl).hostname}</a>.</>}
      </p>
      {flow === claude && claude.status !== "idle" && <ClaudeSignInPanel state={claude} />}
      {flow === chatgpt && chatgpt.status !== "idle" && <ChatGptSignInPanel state={chatgpt} />}
      {flow === ollama && ollama.status !== "idle" && <OllamaSignInPanel state={ollama} />}
      {flow === opencode && opencode.status !== "idle" && <OpencodeSignInPanel state={opencode} />}
      {error && <p className="cx-error" role="alert">{error}</p>}
      <div className="cx-actions">
        {!running && <Button type="submit" disabled={saving}>{flow ? `Sign in with ${plan.short}` : saving ? "Checking…" : "Connect"}</Button>}
        {refused && <Button type="button" variant="ghost" onClick={() => void save(false)}>Connect anyway</Button>}
        {(onCancel || running) && <Button type="button" variant="ghost" disabled={saving} onClick={() => { reset(); if (!running) onCancel?.(); }}>Cancel</Button>}
      </div>
      {id === "claude" && !running && (
        <button type="button" className="cx-link" onClick={() => { reset(); setPasteToken(!pasteToken); }}>
          {pasteToken ? "Sign in with your browser instead" : "Paste a token instead"}
        </button>
      )}
    </form>
  );
}
