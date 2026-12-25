import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatOf, readableCopy, withImages } from "./images.js";

const PNG = Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1");
const WEBP = Buffer.from("RIFF\x10\0\0\0WEBPVP8 ", "latin1");
const heic = (brand: string) => Buffer.from(`\0\0\0\x18ftyp${brand}\0\0\0\0mif1heic`, "latin1");

describe("pictures in a message", () => {
  let dir: string;
  const path = process.env.PATH;
  const file = (name: string, data: Buffer) => { const p = join(dir, name); writeFileSync(p, data); return p; };
  /** Stands in for ImageMagick: answers with its own arguments. */
  const converter = (script: string) => {
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "convert"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, "bin", "convert"), 0o755);
    process.env.PATH = `${join(dir, "bin")}:/bin:/usr/bin`;
  };
  const shown = (content: unknown) => (content as Array<{ type: string; source?: { media_type: string; data: string } }>)
    .filter((b) => b.type === "image").map((b) => [b.source!.media_type, Buffer.from(b.source!.data, "base64").toString()]);

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "images-")); });
  afterEach(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });

  it("tells formats by content", () => {
    expect(formatOf(PNG)).toBe("png");
    expect(formatOf(WEBP)).toBe("webp");
    expect(formatOf(heic("heic"))).toBe("heic");
    expect(formatOf(heic("mif1"))).toBe("heic");
    expect(formatOf(Buffer.from("\0\0\0\x18ftypavif", "latin1"))).toBe("avif");
    expect(formatOf(Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isommp42", "latin1"))).toBeNull();
    expect(formatOf(Buffer.from("<svg/>"))).toBeNull();
    expect(formatOf(Buffer.alloc(0))).toBeNull();
  });

  it("leaves a message without pictures as text", async () => {
    expect(await withImages("hi", undefined)).toBe("hi");
    expect(await withImages("hi", [])).toBe("hi");
  });

  it("puts converted pictures before the words", async () => {
    converter('cat >/dev/null; echo "$@"');
    const content = await withImages("What is this?", [file("a.webp", WEBP), file("b.heic", heic("heic"))]);
    const [a, b] = shown(content);
    expect(a[0]).toBe("image/png");
    expect(a[1]).toMatch(/^webp:-\[0\] .*png:-$/m);
    expect(b[0]).toBe("image/jpeg");
    expect(b[1]).toMatch(/^heic:-\[0\] .*jpeg:-$/m);
    expect((content as unknown[]).at(-1)).toEqual({ type: "text", text: "What is this?" });
  });

  it("makes a JPEG of a heavy PNG", async () => {
    converter('cat >/dev/null; case "$*" in *png:-) head -c 3000000 /dev/zero;; *) echo small;; esac');
    expect(shown(await withImages("x", [file("a.png", PNG)]))).toEqual([["image/jpeg", "small\n"]]);
  });

  it("says which files it could not show", async () => {
    converter("exit 1");
    expect(await withImages("x", [file("a.svg", Buffer.from("<svg/>")), join(dir, "gone.png"), file("c.webp", WEBP)]))
      .toBe("x\n\n[Not shown in this message: a.svg, gone.png, c.webp]");
  });

  it("sends a PNG as it is where there is no converter", async () => {
    process.env.PATH = dir;
    expect(shown(await withImages("x", [file("a.png", PNG)]))[0][0]).toBe("image/png");
  });

  it("gives Read a copy only of formats that need one", async () => {
    converter("cat >/dev/null; echo converted");
    expect(await readableCopy(file("a.png", PNG))).toBeNull();
    expect(await readableCopy(join(dir, "gone.webp"))).toBeNull();
    const copy = (await readableCopy(file("a.webp", WEBP)))!;
    expect(copy).toMatch(/a\.webp\.png$/);
    expect(readFileSync(copy, "utf8")).toBe("converted\n");
  });
});
