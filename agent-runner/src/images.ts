import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/**
 * Pictures as every model takes them: PNG or JPEG, at a size providers accept.
 * Other formats are refused by some, and dropped on the way to others, which
 * leaves the model guessing. Uses ImageMagick, part of the agent image.
 */

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: ShownType; data: string } };

type ShownType = "image/png" | "image/jpeg";
interface Shown { mediaType: ShownType; data: Buffer }

/** Providers shrink bigger pictures anyway, or refuse them. */
const MAX_SIDE = 2000;
/** Above this a PNG becomes a JPEG. */
const MAX_PNG_BYTES = 2 * 1024 * 1024;
/** What one message carries at most; providers cap the whole request. */
const MAX_MESSAGE_BYTES = 12 * 1024 * 1024;
const CONVERT_TIMEOUT_MS = 20_000;

/** The message with its pictures in it. Plain text when it has none. */
export async function withImages(prompt: string, paths: string[] | undefined): Promise<string | ContentBlock[]> {
  if (!paths?.length) return prompt;
  const blocks: ContentBlock[] = [];
  const missing: string[] = [];
  let total = 0;
  for (const path of paths) {
    const shown = await readFile(path).then(toShown).catch(() => null);
    if (!shown || total + shown.data.length > MAX_MESSAGE_BYTES) {
      missing.push(basename(path));
      continue;
    }
    total += shown.data.length;
    blocks.push(
      { type: "text", text: `${basename(path)}:` },
      { type: "image", source: { type: "base64", media_type: shown.mediaType, data: shown.data.toString("base64") } },
    );
  }
  const note = missing.length ? `\n\n[Not shown in this message: ${missing.join(", ")}]` : "";
  return blocks.length ? [...blocks, { type: "text", text: prompt + note }] : prompt + note;
}

/** A readable copy of a picture that Read can't show to every model, or null
 *  when it needs none (or can't be converted). */
export async function readableCopy(path: string): Promise<string | null> {
  if (!/\.(webp|gif|hei[cf]|avif|bmp|tiff?)$/i.test(path)) return null;
  try {
    const shown = await toShown(await readFile(path));
    if (!shown) return null;
    const dir = await mkdtemp(join(tmpdir(), "picture-"));
    const copy = join(dir, `${basename(path)}.${shown.mediaType === "image/png" ? "png" : "jpg"}`);
    await writeFile(copy, shown.data);
    return copy;
  } catch {
    return null;
  }
}

/** By content: names lie, and ImageMagick must not pick a decoder by itself. */
export function formatOf(data: Buffer): string | null {
  const text = (from: number, to: number) => data.toString("latin1", from, to);
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (text(0, 3) === "\xff\xd8\xff") return "jpeg";
  if (/^GIF8[79]a$/.test(text(0, 6))) return "gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  if (text(4, 8) === "ftyp") {
    // The main brand can be a generic one; the others follow it.
    const brands = text(8, Math.min(data.readUInt32BE(0), 64));
    if (/avi[fs]/.test(brands)) return "avif";
    if (/hei[cxms]|hev[cx]|mif1|msf1/.test(brands)) return "heic";
    return null;
  }
  if (text(0, 2) === "BM") return "bmp";
  if (text(0, 4) === "II*\0" || text(0, 4) === "MM\0*") return "tiff";
  return null;
}

async function toShown(data: Buffer): Promise<Shown | null> {
  const format = formatOf(data);
  if (!format) return null;
  const photo = format === "jpeg" || format === "heic" || format === "avif";
  try {
    if (!photo) {
      const png = await convert(data, format, "png");
      if (png.length <= MAX_PNG_BYTES) return { mediaType: "image/png", data: png };
    }
    return { mediaType: "image/jpeg", data: await convert(data, format, "jpeg") };
  } catch {
    // No ImageMagick in this image: these two are fine as they are.
    if ((format === "png" || format === "jpeg") && data.length <= MAX_PNG_BYTES) return { mediaType: `image/${format}`, data };
    return null;
  }
}

function convert(input: Buffer, from: string, to: "png" | "jpeg"): Promise<Buffer> {
  // [0]: the first frame of an animation, the first page of a TIFF.
  const args = [
    `${from}:-[0]`, "-auto-orient", "-resize", `${MAX_SIDE}x${MAX_SIDE}>`,
    ...(to === "jpeg" ? ["-background", "white", "-flatten", "-quality", "88"] : []),
    "-strip", `${to}:-`,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn("convert", args, { stdio: ["pipe", "pipe", "ignore"], timeout: CONVERT_TIMEOUT_MS, killSignal: "SIGKILL" });
    const out: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      const result = Buffer.concat(out);
      if (code === 0 && result.length) resolve(result);
      else reject(new Error(`convert exited with ${code}`));
    });
    // It may leave before it has read everything.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
