import { describe, expect, it } from "vitest";
import { parseGet } from "./terminal-get.js";

const ask = (path: string, kind = "f") => parseGet(`get;${kind};${Buffer.from(path).toString("base64")}`);

describe("parseGet", () => {
  it("reads a file or folder of the workspace", () => {
    expect(ask("/workspace/a/l'été.pdf")).toEqual({ path: "/workspace/a/l'été.pdf", name: "l'été.pdf", folder: false });
    expect(ask("/workspace/a", "d")?.folder).toBe(true);
  });
  it("refuses anything else", () => {
    for (const p of ["/etc/passwd", "/workspace2/a", "/workspace/../etc/passwd", "/workspace/a\u202efdp.exe", "/workspace/a\nb", "/workspace/\x1b[2J"]) expect(ask(p)).toBeNull();
    for (const d of ["", "get;f;", "get;x;YQ==", "put;f;YQ==", "get;f;/w=="]) expect(parseGet(d)).toBeNull();
  });
});
