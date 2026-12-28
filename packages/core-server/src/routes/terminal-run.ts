/**
 * The dashboard's Run button on shell blocks: a chat's blocks run one after the
 * other in one ordinary terminal, so the user sees them there, and a folder or
 * a variable set by one is there for the next.
 *
 * What the client needs to know comes as OSC 7337 (like `vz get`, see
 * terminal-vz.ts), printed by the shell:
 *
 *   run;busy        a command begins, typed by anyone
 *   run;ready;CODE  a prompt: the last command ended with CODE
 *   run;ask         `_vz_run` waits for the block: the number of rows its
 *                   own line took, the block in lines of base64, then `.`
 *   run;start       the block's output follows
 *
 * The client types `eval "$(_vz_run)"$'\n'` (a here-document's last line needs
 * its newline, which `$()` drops). The block doesn't go through the line
 * editor, which would complete tabs and run its lines one by one, and it is not
 * run in a function, where `declare` would stay local. The typed line is then
 * replaced by the block, as if that had been typed.
 *
 * Only for a terminal whose client asked for it (`?run=1`).
 */
const RUN = `() {
  local s l n c=
  s=$(stty -g < /dev/tty); stty -echo < /dev/tty
  printf '\\033]7337;run;ask\\007' > /dev/tty
  read -r n < /dev/tty
  while IFS= read -r l < /dev/tty && [ "$l" != . ]; do c+=$l; done
  stty "$s" < /dev/tty
  c=$(printf %s "$c" | base64 -d; printf x); c=\${c%x}
  printf '\\033[%dA\\r\\033[J\\033[2m$\\033[0m \\033[1m%s\\033[0m\\n\\033]7337;run;start\\007' "$n" "$c" > /dev/tty
  printf %s "$c"
}`;

// Not for the shells started inside: their prompts are not the end of a block.
export const RUN_ENV = {
  "BASH_FUNC__vz_run%%": RUN,
  PROMPT_COMMAND: `printf '\\033]7337;run;ready;%s\\007' "$?"; export -n PROMPT_COMMAND PS0; export -nf _vz_run`,
  PS0: "\\e]7337;run;busy\\a",
};
