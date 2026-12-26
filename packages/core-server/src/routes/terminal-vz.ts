/**
 * `vz get <path>` in a workspace terminal: sends a file to the user's computer.
 *
 * The command only prints a request that the terminal's client (the dashboard or
 * the CLI) understands: OSC 7337 ; get ; f|d ; base64(absolute path). The client
 * asks the user, then downloads over the ordinary file routes. Any program in the
 * container can print the same bytes, so clients must always ask.
 *
 * It is a shell function passed in the environment rather than a file in the
 * image: every image and running container has it, and only in a terminal whose
 * client asked for it (`?vz=1`).
 */
const VZ = `() {
  local p k
  if [ "$1" != get ] || [ $# -ne 2 ]; then
    echo "Usage: vz get <file or folder>   send it to your computer" >&2; return 2
  fi
  p=$(readlink -f -- "$2") && [ -e "$p" ] || { echo "vz: no such file: $2" >&2; return 1; }
  case "$p" in
    /workspace|/workspace/*) ;;
    *) echo "vz: only files under /workspace can be sent" >&2; return 1 ;;
  esac
  [ -r "$p" ] || { echo "vz: cannot read $2" >&2; return 1; }
  if [ -d "$p" ]; then k=d; else k=f; fi
  printf '\\033]7337;get;%s;%s\\007' "$k" "$(printf %s "$p" | base64 | tr -d '\\n')" > /dev/tty
}`;

/** What bash reads an exported function from. */
export const VZ_ENV = { "BASH_FUNC_vz%%": VZ };
