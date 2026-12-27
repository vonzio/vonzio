import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { ConnectionsState } from "@vonzio/shared";
import { Button, Select } from "../../brand/components.js";
import {
  deleteUserAnthropicKey, fetchConnections, fetchModelsForApiKey, fetchUserAnthropicKeys, putConnectionInUse,
  type ProfileModel, type UserAnthropicKey,
} from "../../api/client.js";
import { modelLabel, modelOptions, nextInUse, providerName } from "../../lib/connections.js";
import { useUser } from "../../contexts/UserContext.js";
import { AddConnection } from "./AddConnection.js";
import "./connections.css";

interface ModelList { models: ProfileModel[]; default_model?: string | null; error?: string }

const isClaude = (key: UserAnthropicKey) => key.provider === "api_key" || key.provider === "claude_subscription";

/** Past this many, a list you can type in beats the system's own. */
const LONG_LIST = 40;

function ModelSelect({ label, value, options, onChange }: {
  label: string; value: string; options: Array<{ value: string; label: string }>; onChange: (v: string) => void;
}) {
  if (options.length > LONG_LIST) {
    // Not a <label>: it would pass clicks in the open list back to the button.
    return <div className="cx-field" role="group" aria-label={label}><span>{label}</span><Select searchable label={label} value={value} options={options} onChange={onChange} /></div>;
  }
  return (
    <label className="cx-field">
      <span>{label}</span>
      <select className="vz-input" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** For a server that lists no models: its model names, typed in. */
function ModelInput({ label, value, placeholder, onSave, required }: {
  required?: boolean; label: string; value: string; placeholder: string; onSave: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label className="cx-field">
      <span>{label}</span>
      <input className="vz-input" value={text} placeholder={placeholder} autoComplete="off" autoCapitalize="none" spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (required && !text.trim()) setText(value); else if (text.trim() !== value) onSave(text.trim()); }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
    </label>
  );
}

/**
 * Every connection to a model provider, the one in use, and its two models.
 * Setup starts it empty with the form open; Settings adds editing.
 */
export function ConnectionList({ onReady, refresh, badge, rowActions, canRemove }: {
  /** Whether a connection is in use and the form is closed. */
  onReady?: (ready: boolean, busy: boolean) => void;
  /** Change it to load the list again. */
  refresh?: number;
  badge?: (key: UserAnthropicKey) => ReactNode;
  rowActions?: (key: UserAnthropicKey) => ReactNode;
  canRemove?: (key: UserAnthropicKey) => boolean;
}) {
  const me = useUser();
  const [keys, setKeys] = useState<UserAnthropicKey[] | null>(null);
  const [state, setState] = useState<ConnectionsState | null>(null);
  const [lists, setLists] = useState<Record<string, ModelList>>({});
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const latest = useRef<ConnectionsState | null>(null);
  const loads = useRef(0);
  const choices = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const show = (s: ConnectionsState) => { latest.current = s; if (alive.current) setState(s); };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = async () => {
    const turn = ++loads.current;
    const [k, s] = await Promise.all([fetchUserAnthropicKeys(), fetchConnections()]);
    if (!alive.current || turn !== loads.current) return;
    setKeys(k); show(s);
    for (const key of k) {
      fetchModelsForApiKey(key.id)
        .catch((e): ModelList => ({ models: [], error: e instanceof Error ? e.message : "The models could not be loaded." }))
        .then((list) => { if (alive.current && turn === loads.current) setLists((all) => ({ ...all, [key.id]: list })); });
    }
  };
  const failed = (e: unknown) => { if (alive.current) setError(e instanceof Error ? e.message : "Something went wrong. Try again."); };
  useEffect(() => { load().catch(failed); }, [refresh]);

  /** One change after the other, with the pages behind told about each. */
  const change = (work: () => Promise<unknown>) => {
    setBusy(true); setError("");
    const mine = queue.current.then(async () => {
      try {
        await work();
        window.dispatchEvent(new Event("vonzio:profiles:changed"));
      } catch (e) { failed(e); } finally { if (alive.current && queue.current === mine) setBusy(false); }
    });
    queue.current = mine;
    return mine;
  };
  /** Shown at once, and read again if the server says no. */
  const use = (key_id: string, models: { model?: string; small_model?: string | null } = {}) => {
    const now = latest.current!;
    show({ ...now, in_use: key_id, models: { ...now.models, [key_id]: { ...(now.models[key_id] ?? { model: null, small_model: null }), ...models } } });
    // While a later choice is on screen, only its answer counts.
    const turn = ++choices.current;
    return change(async () => {
      try {
        const s = await putConnectionInUse({ key_id, ...models });
        if (turn === choices.current) show(s);
      } catch (e) {
        if (turn === choices.current) await fetchConnections().then(show, () => {});
        throw e;
      }
    });
  };

  const added = (key?: UserAnthropicKey) => change(async () => {
    setAdding(false);
    // The first one is put to use at once; later ones wait for a click.
    if (key && !(await fetchConnections()).in_use) await putConnectionInUse({ key_id: key.id });
    await load();
  });

  const remove = (key: UserAnthropicKey) => change(async () => {
    const next = latest.current?.in_use === key.id ? nextInUse(keys ?? [], key.id, me.id) : undefined;
    await deleteUserAnthropicKey(key.id);
    setAsking(null);
    try { if (next) await putConnectionInUse({ key_id: next.id }); } finally { await load(); }
  });

  const open = adding || keys?.length === 0;
  const inUse = keys?.find((k) => k.id === state?.in_use);
  // Claude runs on its default model; the others need one to be known.
  const ready = !open && !!inUse && (isClaude(inUse) || !!state?.models[inUse.id]?.model || !!lists[inUse.id]?.default_model);
  useEffect(() => { onReady?.(ready, busy); }, [ready, busy]);

  if (!keys || !state) return error ? <div className="cx"><p className="cx-error" role="alert" style={{ padding: 16 }}>{error}</p></div> : <div className="cx" aria-busy="true" style={{ minHeight: 64 }} />;
  return (
    <div className="cx" role="group" aria-label="Model connections" aria-busy={busy}>
      {keys.map((key) => {
        const on = state.in_use === key.id;
        const list = lists[key.id];
        const own = state.models[key.id];
        const main = own?.model ?? list?.default_model ?? null;
        const removable = canRemove?.(key) ?? key.user_id === me.id;
        const options = modelOptions(list?.models ?? [], main);
        const anthropic = isClaude(key);
        return (
          <div key={key.id} className={on ? "cx-row cx-row--on" : "cx-row"}>
            <div className="cx-row__head">
              <label className="cx-row__pick">
                <input type="radio" name="connection-in-use" checked={on} onChange={() => { setAsking(null); void use(key.id); }} />
                <span className="cx-row__text">
                  <span className="cx-row__title">
                    <span className="cx-row__name">{key.name}</span>
                    {on && <span className="cx-row__use">In use</span>}
                    {badge?.(key)}
                  </span>
                  {!on && <span className="cx-row__sub">{main ? modelLabel(main, list?.models) : list?.error ? "Its models could not be loaded" : providerName(key)}</span>}
                </span>
              </label>
              {rowActions?.(key)}
              {removable && (
                <button type="button" className="cx-icon" aria-label={`Remove ${key.name}`} disabled={busy} onClick={() => setAsking(asking === key.id ? null : key.id)}>
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              )}
            </div>
            {asking === key.id ? (
              <div className="cx-row__body cx-row__ask" role="group" aria-label={`Remove ${key.name}?`}>
                <span>{on && nextInUse(keys, key.id, me.id) ? "Remove it? The next one takes over." : "Remove this connection?"}</span>
                <Button type="button" variant="danger-ghost" disabled={busy} onClick={() => void remove(key)}>Remove</Button>
                <Button type="button" variant="ghost" onClick={() => setAsking(null)}>Keep</Button>
              </div>
            ) : on && (
              <div className="cx-row__body">
                {!list ? <p className="cx-note">Loading models…</p>
                  : list.models.length === 0 ? <>
                    {list.error ? <p className="cx-error" role="alert">{list.error}</p> : <p className="cx-note">This connection lists no models.</p>}
                    {key.provider === "openai" && key.base_url && <p className="cx-note">Type the name of its model and press Enter.</p>}
                    {key.provider === "openai" && key.base_url && (
                      <div className="cx-models">
                        <ModelInput required label="Model" value={main ?? ""} placeholder="Model name" onSave={(model) => void use(key.id, { model })} />
                        <ModelInput label="Small model" value={own?.small_model ?? ""} placeholder="Same as model" onSave={(v) => void use(key.id, { small_model: v || null })} />
                      </div>
                    )}
                  </>
                  : <>
                    <div className="cx-models">
                      <ModelSelect label="Model" value={main ?? ""} onChange={(model) => { if (model) void use(key.id, { model }); }}
                        options={main ? options : [{ value: "", label: "Choose a model" }, ...options]} />
                      <ModelSelect label="Small model" value={own?.small_model ?? ""} onChange={(v) => void use(key.id, { small_model: v || null })}
                        options={[{ value: "", label: anthropic ? "Haiku (default)" : "Same as model" }, ...modelOptions(list.models, own?.small_model ?? null)]} />
                    </div>
                    <p className="cx-note">The small one reads web pages and runs quick helper tasks.</p>
                  </>}
              </div>
            )}
          </div>
        );
      })}
      {error && <p className="cx-error" role="alert" style={{ padding: "12px 16px" }}>{error}</p>}
      {open
        ? <AddConnection title={keys.length ? "Add a connection" : undefined} onAdded={added} onCancel={keys.length ? () => setAdding(false) : undefined} />
        : <button type="button" className="cx-new" onClick={() => setAdding(true)}>+ Add a connection</button>}
    </div>
  );
}
