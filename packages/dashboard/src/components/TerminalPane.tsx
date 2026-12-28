import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Confirm } from "../brand/components.js";
import { workspaceArchiveUrl, workspaceFileUrl } from "../api/client.js";
import { triggerDownload } from "../lib/download.js";
import { dropOffer, type RunTab } from "../lib/run-terminal.js";
import { openShell, type Shell } from "../lib/shell.js";
import { parseGet, type GetRequest } from "../lib/terminal-get.js";

/**
 * A single PTY pane: one xterm.js terminal wired to one shell on the
 * workspace container (`/v1/workspaces/:id/terminal?term=<terminalId>`). It
 * stays MOUNTED while its parent lives — hidden via `visible=false` rather
 * than unmounted — so the shell (and anything running in it) survives tab
 * switches. When shown again it refits to the panel and refocuses.
 */
export function TerminalPane({
  workspaceId,
  terminalId,
  visible,
  onExit,
}: {
  workspaceId: string;
  terminalId: string;
  visible: boolean;
  onExit?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [shell, setShell] = useState<Shell | null>(null);
  // `vz get`: the file the shell offers. One at a time; others are dropped.
  const [offer, setOffer] = useState<GetRequest | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const opened = openShell({
      workspaceId,
      terminalId,
      onOsc: (data) => {
        const request = parseGet(data);
        if (request) setOffer((open) => open ?? request);
      },
      onOpen: () => { if (visible) opened.term.focus(); },
      onExit,
    });
    opened.term.open(hostRef.current);
    setShell(opened);
    return () => { opened.dispose(); setShell(null); };
    // Mount once per (workspace, terminal). visible changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, terminalId]);

  useShown(shell, hostRef, visible, !offer);
  return (
    <>
      <div ref={hostRef} style={{ display: visible ? "block" : "none", width: "100%", height: "100%", padding: 6 }} />
      <FileOffer workspaceId={workspaceId} offer={offer} onAnswered={() => { setOffer(null); shell?.term.focus(); }} />
    </>
  );
}

/** A terminal of the Run button. It isn't this component's: it goes on when this
 *  is unmounted (see lib/run-terminal.ts). */
export function RunPane({ workspaceId, tab, visible }: { workspaceId: string; tab: RunTab; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { shell, host } = tab;
  useEffect(() => {
    const parent = hostRef.current;
    if (!parent || !visible) return;
    if (host.parentElement !== parent) parent.appendChild(host);
    // Only once it is on the page: it measures its characters then.
    if (!shell.term.element) shell.term.open(host);
  }, [shell, host, visible]);

  useShown(shell, hostRef, visible, !tab.offer);
  return (
    <>
      <div ref={hostRef} style={{ display: visible ? "block" : "none", width: "100%", height: "100%", padding: 6 }} />
      <FileOffer workspaceId={workspaceId} offer={visible ? tab.offer : null} onAnswered={() => { dropOffer(tab.id); shell.term.focus(); }} />
    </>
  );
}

/** Keep a terminal the size of its pane, and give it the keyboard when shown. */
function useShown(shell: Shell | null, hostRef: React.RefObject<HTMLDivElement | null>, visible: boolean, takeFocus: boolean) {
  const focus = useRef(takeFocus);
  // Not from the question about a file.
  focus.current = takeFocus;
  useEffect(() => {
    if (!shell || !visible || !hostRef.current) return;
    const ro = new ResizeObserver(() => shell.refit());
    ro.observe(hostRef.current);
    // rAF: wait for the display flip to lay out before measuring.
    const raf = requestAnimationFrame(() => { shell.refit(); if (focus.current) shell.term.focus(); });
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [shell, hostRef, visible]);
}

/** Asks before a file the shell sends (`vz get`) is downloaded. */
function FileOffer({ workspaceId, offer, onAnswered }: { workspaceId: string; offer: GetRequest | null; onAnswered: () => void }) {
  const answer = useCallback((yes: boolean) => {
    if (yes && offer) {
      triggerDownload(offer.folder
        ? workspaceArchiveUrl(workspaceId, [offer.path], offer.name || "workspace")
        : workspaceFileUrl(workspaceId, offer.path));
    }
    onAnswered();
  }, [offer, workspaceId, onAnswered]);
  // It opens while the user types: Enter must not accept it, so Cancel comes first.
  const offerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (offer) offerRef.current?.querySelector("button")?.focus(); }, [offer]);
  if (!offer) return null;
  return createPortal(
    <div ref={offerRef}>
      <Confirm
        open
        title={offer.folder ? "Download this folder?" : "Download this file?"}
        body={
          <span style={{ overflowWrap: "anywhere" }}>
            The terminal wants to send you <strong>{offer.path.replace(/^\/workspace\/?/, "") || "the whole workspace"}</strong>{offer.folder ? ", as a .zip" : ""}.
          </span>
        }
        confirmLabel="Download"
        tone="primary"
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    </div>,
    document.body,
  );
}
