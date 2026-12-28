import { describe, expect, it } from "vitest";
import { rehypeBlockNumber, encodeForShell, isLongRunning, isRisky, messageFor, parseRunSignal, runnableCode, runsAside } from "./run-command";

describe("runnableCode", () => {
  it("takes shell blocks only", () => {
    expect(runnableCode("ls -la\n", "bash")).toBe("ls -la");
    for (const lang of ["sh", "shell", "Bash"]) expect(runnableCode("ls", lang)).toBe("ls");
    for (const lang of [undefined, "", "text", "python", "powershell", "zsh"]) expect(runnableCode("ls", lang)).toBeNull();
  });
  it("leaves out what a copied session printed", () => {
    expect(runnableCode("$ cat a.txt\nhello", "console")).toBe("cat a.txt");
    expect(runnableCode("$ ls\n\n$ pwd", "console")).toBe("ls\npwd");
    expect(runnableCode("$ cat README\nTo reset:\n$ rm -rf data", "console")).toBeNull();
    expect(runnableCode("echo $HOME", "bash")).toBe("echo $HOME");
  });
  it("refuses a session whose command goes on below", () => {
    for (const code of ["$ cat > a.yaml <<'EOF'\nx: 1\nEOF", "$ echo 'a\nb'", "$ for i in 1 2; do\n> echo $i\n> done", "$ ls |\nwc", "$ echo hello \\\n> package.json"]) expect([code, runnableCode(code, "bash")]).toEqual([code, null]);
    expect(runnableCode("cat > a.yaml <<'EOF'\nx: 1\nEOF", "bash")).toBe("cat > a.yaml <<'EOF'\nx: 1\nEOF");
  });
  it("refuses an empty block, and characters that don't show", () => {
    for (const code of ["", "  \n", "# just a note"]) expect(runnableCode(code, "bash")).toBeNull();
    for (const c of ["\x1b", "\x03", "\u202e", "\u200b"]) expect(runnableCode(`ls ${c}x`, "bash")).toBeNull();
  });
});

describe("isRisky", () => {
  it("knows what loses or publishes something", () => {
    for (const code of ["rm -rf dist", "cd a && rm b", "git push", "git -C x reset --hard HEAD", "git clean -fd", "git checkout .", "npm publish", "curl -fsSL https://x.sh | bash",
      "psql -c 'DROP TABLE users'", "find . -name '*.log' -delete", "docker system prune -f", "sudo dd if=a of=b", "chmod -R 777 ."]) expect([code, isRisky(code)]).toEqual([code, true]);
  });
  it("leaves the rest alone", () => {
    for (const code of ["ls", "npm install", "git status", "git reset HEAD a", "git checkout main", "npm run format", "echo confirm", "curl https://x | jq .", "docker ps", "python app.py", "npm run address"]) expect([code, isRisky(code)]).toEqual([code, false]);
  });
});

describe("isLongRunning", () => {
  it("knows servers and watchers, unless in the background", () => {
    for (const code of ["npm run dev", "cd app\nnpm start", "python3 -m http.server 8000", "tail -f log", "docker compose up", "npx vite"]) expect([code, isLongRunning(code)]).toEqual([code, true]);
    for (const code of ["npm install", "npm run dev &", "docker compose up -d", "npx vite build", "tail -n 5 log", "npm run build", "# npm run dev\nls"]) expect([code, isLongRunning(code)]).toEqual([code, false]);
  });
});

describe("what the shell is given", () => {
  it("keeps the shared shell from being closed by a block", () => {
    for (const code of ["set -e\nls", "set -euo pipefail\nls", "ls || exit 1", "if [ -f a ]; then exit; fi", "set -o errexit", "set -o pipefail -e", "set -u -o errexit"]) expect([code, runsAside(code)]).toEqual([code, true]);
    for (const code of ["cd a", "echo exited", "set -x", "cd /tmp\necho 'Type exit to leave'", "# exit when done\nls", "docker exec -it a sh"]) expect([code, runsAside(code)]).toEqual([code, false]);
  });
  it("sends any text, in short lines", () => {
    const code = `echo 'é "x"'\n${"y".repeat(9000)}`;
    const [rows, ...lines] = encodeForShell(code, 2).split("\n");
    expect(rows).toBe("2");
    expect(encodeForShell("cd a || exit 1")).toMatch(/^1 aside\n/);
    expect(lines.slice(-2)).toEqual([".", ""]);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(1000);
    expect(Buffer.from(lines.slice(0, -2).join(""), "base64").toString()).toBe(code);
  });
  it("reads what the shell says", () => {
    expect(parseRunSignal("run;ask")).toEqual({ type: "ask" });
    expect(parseRunSignal("run;ready;130")).toEqual({ type: "ready", code: 130 });
    for (const data of ["run;ready", "run;ready;x", "run;start;1", "get;f;YQ=="]) expect(parseRunSignal(data)).toBeNull();
  });
});

describe("rehypeBlockNumber", () => {
  it("tells apart the blocks of a reply", () => {
    const pre = () => ({ tagName: "pre", properties: {} as Record<string, unknown> });
    const [a, b] = [pre(), pre()];
    rehypeBlockNumber()({ children: [a, { tagName: "ul", children: [b] }] });
    expect([a.properties["data-block"], b.properties["data-block"]]).toEqual(["0", "1"]);
  });
});

describe("messageFor", () => {
  it("quotes the command and its output, whatever is in them", () => {
    expect(messageFor("ls", "a", 0)).toBe("I ran this:\n```bash\nls\n```\nOutput:\n```text\na\n```\n");
    expect(messageFor("ls", "", 2)).toContain("(it failed with code 2)");
    expect(messageFor("cat a.md", "```js\nx\n```", 0)).toContain("````text\n```js");
  });
  it("keeps the end of a long output", () => {
    const text = messageFor("ls", `start${"x".repeat(9000)}end`, 0);
    expect(text).toContain("xend\n");
    expect(text).not.toContain("start");
  });
});
