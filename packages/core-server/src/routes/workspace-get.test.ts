import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ContainerManager } from "@vonzio/shared";
import type { SessionRegistry } from "../container/session-registry.js";
import { VZ_ENV } from "./terminal-vz.js";
import { workspaceFilesRoutes } from "./workspace-files.js";

async function app(files: Record<string, string>) {
  const server = Fastify();
  server.addHook("onRequest", async (request) => { (request as unknown as { user: unknown }).user = { id: "u1", role: "user" }; });
  const containerManager = {
    getContainerStatus: async () => "running",
    async *execInContainer(_id: string, cmd: string[]) {
      if (Object.keys(files).some((f) => cmd.join(" ").includes(`-f '${f.replace(/'/g, `'\\''`)}'`))) yield "yes\n";
    },
    readFile: async (_id: string, path: string) => Buffer.from(files[path] ?? ""),
  } as unknown as ContainerManager;
  const sessionRegistry = { get: () => ({ session_id: "w", container_id: "c", user_id: "u1" }), updateActivity: async () => {} } as unknown as SessionRegistry;
  await server.register(workspaceFilesRoutes, { sessionRegistry, containerManager, maxUploadBytes: 1000 });
  return server;
}

describe("one file as it is (format=raw)", () => {
  it("sends the file under its own name", async () => {
    const res = await (await app({ "/workspace/a/l'été.txt": "hi" })).inject({ url: `/v1/workspaces/w/archive?format=raw&paths=${encodeURIComponent("/workspace/a/l'été.txt")}` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("hi");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="l__t_.txt"; filename*=UTF-8''l%27%C3%A9t%C3%A9.txt`);
  });

  it("refuses what is missing, outside the workspace, or more than one", async () => {
    const server = await app({ "/workspace/a": "a", "/workspace/b": "b" });
    const get = async (q: string) => (await server.inject({ url: `/v1/workspaces/w/archive?format=raw&${q}` })).statusCode;
    expect(await get("paths=/workspace/none")).toBe(404);
    expect(await get("paths=/workspace/a&paths=/workspace/b")).toBe(404);
    expect(await get("paths=/etc/passwd")).toBe(400);
  });
});

describe("the vz command of a terminal", () => {
  // The macOS bash is too old to read functions this way.
  const modern = /version ([5-9]|4\.[3-9])/.test(spawnSync("bash", ["--version"]).stdout?.toString() ?? "");
  const vz = (...args: string[]) => spawnSync("bash", ["-c", 'vz "$@"', "bash", ...args], { env: { PATH: process.env.PATH, ...VZ_ENV } });

  it.runIf(modern)("explains itself, and only offers files of the workspace", () => {
    const file = join(mkdtempSync(join(tmpdir(), "vz-")), "a");
    writeFileSync(file, "a");
    expect(vz().status).toBe(2);
    expect(vz("get", "/none").stderr.toString()).toContain("no such file: /none");
    expect(vz("get", file).stderr.toString()).toContain("only files under /workspace");
  });
});
