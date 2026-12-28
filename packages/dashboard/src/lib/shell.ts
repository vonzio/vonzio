import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { VZ_OSC } from "./terminal-get.js";

/** Why the server closed a terminal (routes/workspace-terminal.ts). */
const CLOSE_REASONS: Record<number, string> = {
  4001: "This chat's workspace is not running. Send a message to start it.",
  4004: "This chat's workspace is not running. Send a message to start it.",
  4011: "The shell could not start.",
  4031: "Too many terminals are open in this chat. Close one and try again.",
};

export interface Shell {
  term: Terminal;
  fit: FitAddon;
  send: (data: string) => void;
  /** Fit to the element it is shown in, when that has a size. */
  refit: () => void;
  dispose: () => void;
}

/** One shell in a workspace's container, and the terminal it writes to. It
 *  works before that terminal is shown, and while it isn't. */
export function openShell({ workspaceId, terminalId, run = false, onOsc, onOpen, onExit, onClose }: {
  workspaceId: string;
  terminalId: string;
  /** A terminal for the Run button (see lib/run-terminal.ts). */
  run?: boolean;
  onOsc: (data: string) => void;
  onOpen?: () => void;
  /** The shell ended by itself. */
  onExit?: () => void;
  /** The connection ended, whatever the reason, unless by `dispose`. */
  onClose?: (reason: string) => void;
}): Shell {
  const term = new Terminal({
    cursorBlink: true,
    // Its value: a canvas, where the characters are measured, does not know variables.
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--vz-font-mono").trim() || "ui-monospace, monospace",
    fontSize: 13,
    theme: { background: "#0a0a0a", foreground: "#e4e4e7" },
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.parser.registerOscHandler(VZ_OSC, (data) => { onOsc(data); return true; });

  const token = localStorage.getItem("vonzio_admin_token") ?? "";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(
    `${proto}//${window.location.host}/v1/workspaces/${workspaceId}/terminal` +
      `?term=${encodeURIComponent(terminalId)}&vz=1${run ? "&run=1" : ""}&token=${encodeURIComponent(token)}`,
  );
  ws.binaryType = "arraybuffer";

  const sendJson = (msg: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
  const send = (data: string) => sendJson({ type: "stdin", data });
  const sendResize = () => sendJson({ type: "resize", cols: term.cols, rows: term.rows });

  ws.onopen = () => { sendResize(); onOpen?.(); };
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") {
      term.write(new Uint8Array(e.data as ArrayBuffer));
      return;
    }
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === "exit") {
        term.write(`\r\n\x1b[90m[process exited${msg.code != null ? ` with code ${msg.code}` : ""}]\x1b[0m\r\n`);
        // After what is still being written.
        term.write("", () => onExit?.());
      }
    } catch { /* ignore */ }
  };
  ws.onclose = (e) => term.write("", () => onClose?.(CLOSE_REASONS[e.code] ?? "The terminal closed."));
  const onData = term.onData(send);

  return {
    term,
    fit,
    send,
    refit: () => { if (safeFit(fit)) sendResize(); },
    dispose: () => {
      onData.dispose();
      ws.onmessage = ws.onopen = ws.onclose = null;
      try { ws.close(); } catch { /* noop */ }
      term.dispose();
    },
  };
}

/** Fit only when the host has real dimensions: hidden (display:none) it is 0×0,
 *  and xterm would be clamped to one row. Returns whether it fit. */
function safeFit(fit: FitAddon): boolean {
  try {
    const dims = fit.proposeDimensions();
    if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols < 1 || dims.rows < 1) {
      return false;
    }
    fit.fit();
    return true;
  } catch {
    return false;
  }
}
