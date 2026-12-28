const SHELLS = new Set(["bash", "sh", "shell", "zsh", "console", "shell-session", "shellsession"]);

/** What the Run button of a code block runs, or null when it isn't one to run. */
export function runnableCode(code: string, lang?: string): string | null {
  if (!SHELLS.has((lang ?? "").toLowerCase())) return null;
  // Characters that don't show: the block would not run what it says.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(code)) return null;
  let text = code.replace(/\r\n?/g, "\n");
  // A copied session: `$ command`, then what it printed.
  if (/^\s*\$ /.test(text)) {
    const lines: string[] = [];
    let goesOn = false;
    for (const line of text.split("\n")) {
      const command: string | null = /^\s*\$ (.*)$/.exec(line)?.[1] ?? (goesOn ? line : null);
      if (command === null) continue;
      lines.push(command);
      goesOn = command.endsWith("\\");
    }
    text = lines.join("\n");
  }
  text = text.trim();
  // Nothing but comments.
  if (!text.split("\n").some((line) => line.trim() && !line.trim().startsWith("#"))) return null;
  return text;
}

/** Commands that lose or publish something. A help to notice them, not a guard. */
const RISKY = [
  /\b(?:rm|rmdir|shred|truncate|dd|mkfs\S*|wipefs)\s/,
  /\bfind\b[^\n]*\s-delete\b/,
  /\bgit\s+(?:[^\n]*\s)?(?:push|clean|reset\s+(?:[^\n]*\s)?--hard|checkout\s+(?:--\s|\.)|restore\s|branch\s+-D|stash\s+(?:drop|clear))/,
  /\b(?:npm|pnpm|yarn|cargo|gem)\s+(?:publish|unpublish)\b/,
  /\b(?:drop|truncate)\s+(?:table|database|schema)\b|\bdelete\s+from\b/i,
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/,
  /\b(?:kill|pkill|killall|shutdown|reboot)\s/,
  /\bch(?:mod|own)\s+(?:[^\n]*\s)?-\w*R/,
  /\b(?:docker|kubectl|terraform)\s+(?:[^\n]*\s)?(?:rm|rmi|prune|delete|destroy|apply)\b/,
];
export const isRisky = (code: string): boolean => RISKY.some((re) => re.test(code));

/** Servers and watchers: they don't end, and hold up the blocks after them. */
const LONG_RUNNING = new RegExp(
  [
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch|preview)\b/,
    /\b(?:vite|nodemon|webpack\s+serve|next\s+dev|astro\s+dev)\b(?!\s+(?:build|--version))/,
    /\bpython3?\s+-m\s+http\.server\b/,
    /\b(?:uvicorn|gunicorn|flask\s+run|streamlit\s+run|manage\.py\s+runserver|php\s+-S|rails\s+s)\b/,
    /\b(?:tail|journalctl)\s+(?:[^\n]*\s)?-\w*[fF]\b/,
    /\bdocker[ -]compose\s+up\b(?![^\n]*\s-d\b)/,
    /\s--watch\b/,
  ].map((re) => re.source).join("|"),
);
/** One sent to the background (`&`) does end. */
export const isLongRunning = (code: string): boolean => {
  const line = code.split("\n").find((l) => !l.trim().startsWith("#") && LONG_RUNNING.test(l));
  return !!line && !/&\s*$/.test(line);
};

/** What the shared shell is given. `exit` and `set -e` would end that shell, so
 *  a block with one runs on its own: what it sets doesn't stay. */
export const forSharedShell = (code: string): string =>
  /\bexit\b|\bset\s+(?:-\w*e|-o\s+errexit)|\bexec\s/.test(code) ? `(\n${code}\n)` : code;

/** The lines `_vz_run` reads (terminal-run.ts). A terminal's line holds 4095 characters. */
export function encodeForShell(code: string, rows = 1): string {
  const bytes = new TextEncoder().encode(code);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `${rows}\n` + (btoa(binary).match(/.{1,1000}/g) ?? []).map((l) => `${l}\n`).join("") + ".\n";
}

export type RunSignal = { type: "busy" | "ask" | "start" } | { type: "ready"; code: number };

export function parseRunSignal(data: string): RunSignal | null {
  const m = /^run;(?:(busy|ask|start)|ready;(\d{1,3}))$/.exec(data);
  if (!m) return null;
  return m[1] ? { type: m[1] as "busy" | "ask" | "start" } : { type: "ready", code: Number(m[2]) };
}

const MAX_IN_MESSAGE = 8000;
/** What "Add to message" writes: the end of a long output, where errors are. */
export function messageFor(code: string, output: string, exitCode: number | null): string {
  const cut = output.length > MAX_IN_MESSAGE;
  const text = cut ? `…\n${output.slice(-MAX_IN_MESSAGE)}` : output || "(no output)";
  const longest = Math.max(2, ...(`${code}\n${text}`.match(/`+/g) ?? []).map((t) => t.length));
  const fence = "`".repeat(longest + 1);
  const how = exitCode ? ` (it failed with code ${exitCode})` : "";
  return `I ran this${how}:\n${fence}bash\n${code}\n${fence}\nOutput:\n${fence}text\n${text}\n${fence}\n`;
}
