/**
 * ModelPicker — composer-footer pill for the per-conversation model.
 *
 * Offers every model the user can reach, on any of their keys, so a workspace
 * can switch provider mid-chat: recent ones first, then each key folded, with a
 * search over all of them. A
 * selection always reports both the model and the key it came from, and that
 * pair is persisted as the conversation's override — so a picked model runs on
 * its own key even if the profile's key is (or later becomes) a different one.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Check } from "lucide-react";
import { fetchAllUserModels, type ProfileModel, type KeyModelGroup, type ProfileSummary, type WorkspaceSummary } from "../api/client.js";
import { Icon } from "../brand/components.js";
import { MODEL_DISPLAY_FALLBACK, modelChipLabel } from "../lib/model-display.js";
import { foldVersions, keyLabel, modelName, recentModels, searchModels, type ModelChoice } from "../lib/model-list.js";

interface Props {
  /** The profile's attached key — used to mark the profile default in the list. */
  profileApiKeyId: string | null;
  profileDefaultModel: string | null;
  /** Current per-conversation model override (null = profile default). */
  value: string | null;
  /** Current per-conversation key override (null = profile's key). */
  apiKeyIdOverride: string | null;
  /** The user's chats and agents: where the recent models come from. */
  workspaces: WorkspaceSummary[];
  profiles: ProfileSummary[];
  /** (model, apiKeyId) — apiKeyId is the key the model was listed under (null
   *  only on reset, or for the keyless fallback list). */
  onChange: (model: string | null, apiKeyId: string | null) => void;
  disabled?: boolean;
}

const FALLBACK_MODELS: ProfileModel[] = Object.entries(MODEL_DISPLAY_FALLBACK).map(
  ([id, display_name]) => ({ id, display_name, provider: "anthropic" as const }),
);

/** Up to this many models in all, keys start unfolded. */
const SHORT_LIST = 8;

export function ModelPicker({ profileApiKeyId, profileDefaultModel, value, apiKeyIdOverride, workspaces, profiles, onChange, disabled }: Props) {
  const [groups, setGroups] = useState<KeyModelGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Keys and version lists the user folded or unfolded.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const ref = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Load models across all of the user's keys. Degrade to a hardcoded set
  // ONLY when the profile already has a key attached and the endpoint is
  // unreachable/empty (transient) — so a keyed user isn't stranded. A profile
  // with NO key attached shows the honest empty state instead of a fallback
  // list that would falsely imply platform models are available.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const fallback: KeyModelGroup[] = profileApiKeyId
      ? [{ key_id: profileApiKeyId, key_name: "Models", provider: "anthropic", models: FALLBACK_MODELS }]
      : [];
    fetchAllUserModels()
      .then((res) => {
        if (cancelled) return;
        const withModels = (res.keys ?? []).filter((g) => g.models.length > 0);
        setGroups(withModels.length > 0 ? withModels : fallback);
      })
      .catch(() => {
        if (!cancelled) setGroups(fallback);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profileApiKeyId]);

  // Close menu on outside click.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Auto-focus search on open, except on touch, where the keyboard would cover
  // the list. Start afresh on close.
  useEffect(() => {
    if (open) {
      if (window.matchMedia("(pointer: coarse)").matches) return;
      const t = setTimeout(() => searchRef.current?.focus(), 0);
      return () => clearTimeout(t);
    }
    setQuery("");
    setToggled({});
  }, [open]);

  // The key whose model is currently effective (override, else profile's).
  const effectiveKeyId = apiKeyIdOverride ?? profileApiKeyId;
  const allModels = useMemo(() => groups.flatMap((g) => g.models), [groups]);
  // The chip names the key the turn will actually run on: the conversation's
  // key override, else the agent's key — the same model id can exist on
  // several providers (kimi-k3 on Ollama Cloud and OpenCode).
  const effectiveGroup = groups.find((g) => g.key_id === effectiveKeyId);
  const effectiveModelId = value ?? profileDefaultModel ?? effectiveGroup?.default_model ?? null;
  const effectiveModel = effectiveModelId
    ? effectiveGroup?.models.find((m) => m.id === effectiveModelId) ?? allModels.find((m) => m.id === effectiveModelId)
    : undefined;
  const chip = modelChipLabel({
    provider: effectiveGroup?.provider,
    keyName: effectiveGroup?.key_name,
    modelId: effectiveModelId,
    modelName: effectiveModel?.display_name,
  });

  const overridden = !!value || !!apiKeyIdOverride;
  const pillBg = overridden ? "color-mix(in srgb, var(--vz-sodium) 10%, transparent)" : "transparent";
  const pillColor = overridden ? "var(--vz-sodium)" : "var(--vz-muted-2)";
  const pillBorder = overridden
    ? "1px solid color-mix(in srgb, var(--vz-sodium) 30%, transparent)"
    : "1px solid transparent";

  const results = useMemo(() => (query.trim() ? searchModels(groups, query) : null), [groups, query]);
  const recent = useMemo(
    () => recentModels(groups, { model: effectiveModelId, keyId: effectiveKeyId }, workspaces, profiles),
    [groups, effectiveModelId, effectiveKeyId, workspaces, profiles],
  );
  const startOpen = groups.length === 1 || allModels.length <= SHORT_LIST;
  const isOpen = (id: string, byDefault = false) => toggled[id] ?? byDefault;
  const toggle = (id: string, byDefault = false) => setToggled((t) => ({ ...t, [id]: !(t[id] ?? byDefault) }));
  // The key to persist with a picked model: always the key it was listed under,
  // even when that's the profile's own key. Leaving it null for "same as the
  // profile" made the server pair the model with whatever key the profile has
  // at dispatch time — wrong when the profile was rebound (or the dashboard's
  // copy of it was stale), e.g. an Ollama model sent to a ChatGPT key. Only an
  // empty fallback id maps to null, so we never store a junk "" override.
  const overrideKeyFor = (keyId: string): string | null => keyId || null;

  const pick = ({ model, group }: ModelChoice) => {
    onChange(model.id, overrideKeyFor(group.key_id));
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Enter" && e.target === searchRef.current) {
      e.preventDefault();
      if (results?.[0]) pick(results[0]);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const stops = [...(menuRef.current?.querySelectorAll<HTMLElement>("input, button") ?? [])];
      const next = stops.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1);
      stops[Math.max(0, Math.min(stops.length - 1, next))]?.focus();
    }
  };

  const row = (choice: ModelChoice, { showKey, indent }: { showKey: boolean; indent?: boolean }) => {
    const { model, group } = choice;
    const isCurrent = model.id === effectiveModelId && group.key_id === effectiveKeyId;
    const isDefault = model.id === profileDefaultModel && group.key_id === profileApiKeyId;
    return (
      <button
        key={`${group.key_id}:${model.id}`}
        type="button"
        aria-current={isCurrent || undefined}
        className={`vz-menu__item ${isCurrent ? "vz-menu__item--active" : ""}`}
        onClick={() => pick(choice)}
        title={model.id}
        style={{ gap: 8, paddingLeft: indent ? 28 : undefined }}
      >
        <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>{modelName(choice)}</span>
        {showKey && groups.length > 1 && (
          <span className="truncate" style={{ flex: "0 1 auto", maxWidth: "50%", fontSize: 12, color: "var(--vz-muted-2)" }}>{keyLabel(group, groups)}</span>
        )}
        {isDefault && <span className="shrink-0" style={{ fontSize: 12, color: "var(--vz-muted-2)" }}>{showKey && groups.length > 1 ? "· default" : "default"}</span>}
        {isCurrent && <Check size={14} className="shrink-0" style={{ color: "var(--vz-sodium)" }} />}
      </button>
    );
  };

  if (loading && groups.length === 0) {
    return (
      <span
        style={{
          fontFamily: "var(--vz-font-mono)",
          fontSize: 11.5,
          color: "var(--vz-muted-2)",
          letterSpacing: "0.02em",
          padding: "2px 8px",
        }}
      >
        loading…
      </span>
    );
  }

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        type="button"
        onMouseDown={(e) => {
          if (!disabled) e.stopPropagation();
        }}
        onClick={(e) => {
          if (disabled) return;
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        disabled={disabled}
        title={overridden ? `This conversation: ${chip.title}` : `Agent default: ${chip.title}`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "2px 8px",
          borderRadius: "var(--vz-radius-sm)",
          background: pillBg,
          border: pillBorder,
          color: pillColor,
          fontFamily: "var(--vz-font-mono)",
          fontSize: 11.5,
          fontWeight: 500,
          letterSpacing: "0.02em",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.6 : 1,
          transition: "background var(--vz-fast) var(--vz-ease), color var(--vz-fast) var(--vz-ease), border-color var(--vz-fast) var(--vz-ease)",
        }}
      >
        <span style={{ maxWidth: "min(240px, 50vw)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{chip.label}</span>
        <Icon.chevron width="11" height="11" />
      </button>
      {open && (
        <div
          ref={menuRef}
          className="vz-menu"
          onKeyDown={onKeyDown}
          style={{
            position: "absolute",
            bottom: "calc(100% + 4px)",
            left: 0,
            width: "min(340px, calc(100vw - 56px))",
            maxHeight: "min(60vh, 420px)",
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
            padding: 0,
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid var(--vz-border)", flexShrink: 0 }}>
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search models or keys…"
              aria-label="Search models or keys"
              className="vz-question-input"
              style={{
                width: "100%",
                background: "var(--vz-mute)",
                border: "1px solid var(--vz-border)",
                borderRadius: "var(--vz-radius-sm)",
                padding: "6px 10px",
                fontFamily: "var(--vz-font-mono)",
                fontSize: 12,
                color: "var(--vz-ink-2)",
                outline: "none",
              }}
            />
          </div>

          {/* Keyed, so each search starts at the top. */}
          <div key={query.trim()} style={{ overflowY: "auto", flex: 1, padding: 6, display: "flex", flexDirection: "column", gap: 1 }}>
            {allModels.length === 0 || results?.length === 0 ? (
              <div className="vz-menu__item" style={{ color: "var(--vz-muted-2)", cursor: "default" }}>
                {allModels.length === 0 ? "no models available" : "no match"}
              </div>
            ) : results ? (
              results.map((c) => row(c, { showKey: true }))
            ) : (
              <>
                {allModels.length > SHORT_LIST && recent.length > 0 && (
                  <>
                    <div className="vz-menu__label">Recent</div>
                    {recent.map((c) => row(c, { showKey: true }))}
                    <div className="vz-menu__sep" />
                  </>
                )}
                {groups.map((g) => {
                  const unfolded = isOpen(g.key_id, startOpen);
                  const { main, versions } = foldVersions(g.models);
                  const versionsId = `${g.key_id}:versions`;
                  const Chevron = unfolded ? ChevronDown : ChevronRight;
                  return (
                    <div key={`${g.key_id || "profile"}:${g.provider}`} style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      {groups.length > 1 && (
                        <button type="button" aria-expanded={unfolded} className="vz-menu__item" onClick={() => toggle(g.key_id, startOpen)} style={{ gap: 6 }}>
                          <Chevron size={12} className="shrink-0" style={{ color: "var(--vz-muted-2)" }} />
                          <span className="truncate" style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{keyLabel(g, groups)}</span>
                          <span className="shrink-0" style={{ fontSize: 12, color: "var(--vz-muted-2)" }}>
                            {main.length} {main.length === 1 ? "model" : "models"}
                          </span>
                        </button>
                      )}
                      {unfolded && main.map((model) => row({ model, group: g }, { showKey: false, indent: groups.length > 1 }))}
                      {unfolded && versions.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={isOpen(versionsId)}
                          className="vz-menu__item"
                          onClick={() => toggle(versionsId)}
                          style={{ paddingLeft: groups.length > 1 ? 28 : undefined, fontSize: 12.5, color: "var(--vz-muted-2)" }}
                        >
                          {isOpen(versionsId) ? "Hide" : "Show"} {versions.length} other {versions.length === 1 ? "version" : "versions"}
                        </button>
                      )}
                      {unfolded && isOpen(versionsId) && versions.map((model) => row({ model, group: g }, { showKey: false, indent: groups.length > 1 }))}
                    </div>
                  );
                })}
              </>
            )}
          </div>

          {overridden && (
            <div style={{ borderTop: "1px solid var(--vz-border)", padding: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="vz-menu__item"
                onClick={() => {
                  onChange(null, null);
                  setOpen(false);
                }}
                style={{ color: "var(--vz-muted-2)", fontSize: 12.5 }}
              >
                Reset to the agent's default
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
