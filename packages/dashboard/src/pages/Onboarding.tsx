import { useEffect, useRef, useState } from "react";
import { createProfile, fetchConnections } from "../api/client.js";
import { ThemeToggle } from "../components/ThemeToggle.js";
import { ConnectionList } from "../components/connections/ConnectionList.js";
import { stepAfterSetup } from "../components/OnboardingHost.js";
import type { OnboardingStepReg } from "../registry/index.js";
import { Button } from "../brand/components.js";
import "./login.css";

/**
 * First-run setup, shown while a signed-in user has no agent. It is the
 * connection list of Settings, empty and with its form open: the first
 * connection creates the default agent, with the models shown in its row.
 * Same page chrome as Login and Setup.
 */
export function Onboarding({ onDone }: { onDone: () => void; ollamaEnabled?: boolean }) {
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState("");
  // Looked up while the user checks the models, so that nobody waits for it.
  const lookup = useRef<Promise<OnboardingStepReg | null> | null>(null);
  const [hint, setHint] = useState<OnboardingStepReg | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => { if (ready) lookup.current ??= stepAfterSetup(); }, [ready]);
  const start = async () => {
    setLeaving(true);
    const step = await Promise.race([lookup.current, new Promise<null>((done) => { setTimeout(() => done(null), 3000); })]);
    if (step) setHint(step); else onDone();
  };
  const Hint = hint?.component;

  // For someone who wants to look around first: an agent without a key. The
  // chat page then asks for a connection when one is needed.
  const skip = async () => {
    setError(""); setSkipping(true);
    try {
      // Made already when a connection was added and removed again.
      if (!(await fetchConnections()).agent) await createProfile({ name: "default" });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup could not be skipped. Try again.");
      setSkipping(false);
    }
  };

  return (
    <div className="sodium-shell">
      <div style={{ position: "absolute", top: 16, right: 16, zIndex: 10 }}>
        <ThemeToggle className="vz-action-btn" />
      </div>
      <div className="login-stage">
        <a href="/" className="login-brand" aria-label="vonzio">
          <span className="vm" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 64 64">
              <path d="M18 22 L32 44 L46 22" fill="none" stroke="var(--vz-sodium)" strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round" />
              <rect x="22" y="49" width="20" height="3.5" rx="1.75" fill="var(--vz-sodium)" />
            </svg>
          </span>
          <span><span className="vletter">v</span>onzio</span>
        </a>
        {Hint ? <div className="cx-setup"><Hint onNext={onDone} onSkip={onDone} /></div> : <div className="cx-setup">
          <div>
            <h1>Connect a <em>model.</em></h1>
            <p className="cx-setup__lede">
              {ready ? "You are connected. Check the models, then start." : "Use a subscription you already have, an API key, or your own server."}
            </p>
          </div>
          <ConnectionList onReady={(ok, busy) => { setReady(ok); setSaving(busy); }} />
          {ready && <Button type="button" className="cx-setup__start" disabled={saving || leaving} onClick={() => void start()}>Start chatting</Button>}
          {error && <p className="login-error" role="alert">{error}</p>}
          <p className="cx-setup__foot">You can add more or switch later in Settings.</p>
          {!ready && (
            <button type="button" className="cx-setup__skip" onClick={() => void skip()} disabled={skipping || saving}>
              {skipping ? "Setting up…" : "Skip for now"}
            </button>
          )}
        </div>}
        <div className="login-footer">
          <span className="status">self-hosted · your keys stay here</span>
        </div>
      </div>
    </div>
  );
}
