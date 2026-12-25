/**
 * Ollama model picker with dynamic model loading.
 * Delete this file to remove Ollama support from the dashboard.
 */
import { useState, useEffect } from "react";
import { fetchOllamaModels } from "../api/client.js";
import { Select } from "../brand/components.js";

interface Props {
  apiKeyId: string;
  value: string;
  onChange: (value: string) => void;
  /** Offers an empty choice with this label. */
  emptyLabel?: string;
}

export function OllamaModelPicker({ apiKeyId, value, onChange, emptyLabel }: Props) {
  const [models, setModels] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!apiKeyId) return;
    let cancelled = false;
    setLoading(true);
    fetchOllamaModels(apiKeyId)
      .then((res) => {
        if (cancelled) return;
        setModels(res.models);
        // Self-heal a stale cross-provider model (e.g. a claude-* id left over
        // from a previous key): once the real list loads, if the current value
        // isn't a valid model for THIS key, reset to the first available one.
        // Only when the list actually loaded (non-empty) so a transient
        // empty/errored fetch never clobbers a valid selection.
        if (value && res.models.length > 0 && !res.models.some((m) => m.id === value)) {
          onChange(emptyLabel ? "" : res.models[0].id);
        }
      })
      .catch(() => { if (!cancelled) setModels([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKeyId]);

  const sortedModels = [...models].sort((a, b) => a.name.localeCompare(b.name));
  // Keep an "orphan" entry visible if the saved value isn't in the loaded list,
  // so the user doesn't lose their selection when models change.
  const orphan = value && !models.some((m) => m.id === value)
    ? [{ value, label: value }]
    : [];
  return (
    <Select
      value={value}
      onChange={onChange}
      placeholder={loading ? "Loading models…" : "Select model"}
      options={[
        ...(emptyLabel ? [{ value: "", label: emptyLabel }] : []),
        ...orphan,
        ...sortedModels.map((m) => ({ value: m.id, label: m.name })),
      ]}
      searchable
    />
  );
}
