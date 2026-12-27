import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle } from "lucide-react";
import type { UserAnthropicKey } from "../api/client.js";

/**
 * Device-code sign-in (ChatGPT, OpenCode) — the SHARED state machine and
 * inline panel, used by Settings → Connections and the onboarding wizard.
 *
 * The hook owns the whole flow: start → device code → open verify tab → poll
 * until approved / timeout / cancel. The server's poll route creates the
 * credential AND attaches it to (or creates) the default profile, so callers
 * only need `onConnected` to refresh their own view of the world.
 *
 * Presentation is a separate, chrome-free `<DeviceSignInPanel>` (inline
 * styles over CSS vars only) so it drops into the settings `Modal` and the
 * onboarding `login-card` alike.
 */

export type DeviceSignInStatus = "idle" | "starting" | "waiting" | "created" | "error";

/** `user_code` is absent where the page itself asks for a click (Ollama). */
interface DeviceInfo { user_code?: string; verify_url: string }

export interface DeviceSignInState {
  status: DeviceSignInStatus;
  info: DeviceInfo | null;
  error: string;
  /** Kick off (or restart) the device-login flow. No-op while one is running. */
  start: () => void;
  /** Abort a running flow and reset to idle (also safe when nothing runs). */
  cancel: () => void;
}

/** Called once connected, with the saved key. */
export type OnConnected = (key?: UserAnthropicKey) => void;

/** One provider's device flow: start it, then poll the started attempt. */
export interface DeviceFlow {
  start: () => Promise<{
    user_code?: string;
    verify_url: string;
    interval_sec: number;
    /** One poll of this attempt. */
    poll: () => Promise<{ status: string; key?: UserAnthropicKey }>;
  }>;
}

export function useDeviceSignIn(flow: DeviceFlow, onConnected?: OnConnected): DeviceSignInState {
  const [status, setStatus] = useState<DeviceSignInStatus>("idle");
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [error, setError] = useState("");
  // Per-attempt generation token. Every start() claims a new generation and
  // every cancel/unmount bumps it, so a superseded attempt (sleeping in its
  // poll timeout) can never resume, touch state, or fire onConnected — a
  // shared boolean abort flag gets un-aborted by the next start().
  const genRef = useRef(0);
  // Guard setState-after-unmount: a poll loop can outlive the component.
  const mountedRef = useRef(true);
  // Always call the LATEST onConnected — the closure captured at start() time
  // goes stale if the parent re-renders during the (up to 15 min) poll.
  const onConnectedRef = useRef(onConnected);
  useEffect(() => { onConnectedRef.current = onConnected; });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      genRef.current++;
    };
  }, []);

  const start = async () => {
    if (status === "starting" || status === "waiting") return;
    const gen = ++genRef.current;
    const live = () => mountedRef.current && genRef.current === gen;
    setStatus("starting"); setError(""); setInfo(null);
    try {
      const s = await flow.start();
      if (!live()) return;
      setInfo({ user_code: s.user_code, verify_url: s.verify_url });
      setStatus("waiting");
      window.open(s.verify_url, "_blank", "noopener");
      let intervalMs = Math.max(2000, (s.interval_sec || 5) * 1000);
      const deadline = Date.now() + 15 * 60 * 1000;
      // Poll until the user approves in their browser (or it times out / cancels).
      while (live() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, intervalMs));
        if (!live()) return;
        const p = await s.poll();
        if (!live()) return;
        if (p.status === "created") {
          setStatus("created");
          onConnectedRef.current?.(p.key);
          return;
        }
        // RFC 8628: each slow_down adds 5 s to the interval.
        if (p.status === "slow_down") intervalMs += 5000;
        // pending → keep waiting
      }
      if (live()) {
        setStatus("error"); setError("Sign-in timed out. Try again.");
      }
    } catch (e) {
      if (!live()) return;
      setStatus("error");
      setError(e instanceof Error ? e.message : "Sign-in failed.");
    }
  };

  const cancel = () => {
    genRef.current++;
    if (mountedRef.current) { setStatus("idle"); setInfo(null); setError(""); }
  };

  return { status, info, error, start, cancel };
}

/** Chrome-free rendering of the flow's current state — embed anywhere. */
export function DeviceSignInPanel({ state, provider, connected, hint }: {
  state: DeviceSignInState;
  /** Names the tab that opened ("A ChatGPT tab should have opened"). */
  provider: string;
  /** Success line ("Your ChatGPT subscription is ready to use."). */
  connected: string;
  /** Shown while waiting and on failure. */
  hint?: ReactNode;
}) {
  const { status, info, error } = state;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontSize: 13.5, lineHeight: 1.5, color: "var(--vz-ink)" }}>
      {status === "starting" && <div style={{ color: "var(--vz-muted)" }}>Starting sign-in…</div>}
      {status === "waiting" && info && (
        <>
          <div>{/^[AEIO]/.test(provider) ? "An" : "A"} {provider} tab should have opened. {info.user_code ? "Enter this code there to connect your account:" : "Click Connect there."}</div>
          {info.user_code && <div style={{ textAlign: "center", fontFamily: "var(--vz-font-mono)", fontSize: 26, letterSpacing: 3, fontWeight: 600, padding: "12px 0", color: "var(--vz-sodium)" }}>
            {info.user_code}
          </div>}
          <div style={{ fontSize: 12.5, color: "var(--vz-muted)" }}>
            Didn't open?{" "}
            <a href={info.verify_url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vz-sodium)", overflowWrap: "anywhere" }}>{info.user_code ? info.verify_url : "Open the page"}</a>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--vz-muted)" }}>Waiting for approval…</div>
          {hint}
        </>
      )}
      {status === "created" && (
        <div style={{ color: "var(--vz-ok, #2faa6a)", display: "flex", alignItems: "center", gap: 8 }}>
          <CheckCircle size={16} /> Connected. {connected}
        </div>
      )}
      {status === "error" && (
        <>
          <div style={{ color: "var(--vz-fail)" }} role="alert">{error}</div>
          {hint}
        </>
      )}
    </div>
  );
}

/** Small print under the panel, styled like the rest of it. */
export function DeviceSignInHint({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: 12.5, color: "var(--vz-muted)", borderTop: "1px solid var(--vz-border)", paddingTop: 10 }}>
      {children}
    </div>
  );
}
