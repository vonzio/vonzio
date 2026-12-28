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
 *                   own line took (then ` aside`, see below), the block in
 *                   lines of base64, then `.`
 *   run;start       the block's output follows
 *
 * The client types `eval "$(_vz_run)"$'\n'` (a here-document's last line needs
 * its newline, which `$()` drops). The block doesn't go through the line
 * editor, which would complete tabs and run its lines one by one, and it is not
 * run in a function, where `declare` would stay local. The typed line is then
 * replaced by the block, as if that had been typed.
 *
 * A block that would end this shell (`exit`, `set -e`) runs aside, in a
 * subshell. The folder it ends in is kept: `_vz_run FILE CODE`, after it, goes
 * there. ("cd app || exit 1", then "rm -r build" in the next block.)
 *
 * Only for a terminal whose client asked for it (`?run=1`).
 */
const RUN = `() {
  local s l n a f c=
  if [ $# = 2 ]; then
    l=$(cat "$1"; printf x); rm -f "$1"; l=\${l%x}; l=\${l%$'\\n'}
    [ -z "$l" ] || [ "$l" = "$PWD" ] || cd "$l"
    return "$2"
  fi
  s=$(stty -g < /dev/tty); stty -echo < /dev/tty
  printf '\\033[?1047l\\033]7337;run;ask\\007' > /dev/tty
  IFS=' ' read -r n a < /dev/tty
  while IFS= read -r l < /dev/tty && [ "$l" != . ]; do c+=$l; done
  stty "$s" < /dev/tty
  c=$(printf %s "$c" | base64 -d; printf x); c=\${c%x}
  printf '\\033[%dA\\r\\033[J\\033[2m$\\033[0m \\033[1m%s\\033[0m\\n\\033]7337;run;start\\007' "$n" "$c" > /dev/tty
  if [ "$a" = aside ]; then
    f=$(mktemp)
    c="(trap 'pwd > $f' EXIT"$'\\n'"$c"$'\\n'")"$'\\n'"_vz_run $f \\$?"
  fi
  printf %s "$c"
}`;

// Not for the shells started inside: their prompts are not the end of a block.
export const RUN_ENV = {
  "BASH_FUNC__vz_run%%": RUN,
  PROMPT_COMMAND: `printf '\\033]7337;run;ready;%s\\007' "$?"; export -n PROMPT_COMMAND PS0; export -nf _vz_run`,
  PS0: "\\e]7337;run;busy\\a",
};
