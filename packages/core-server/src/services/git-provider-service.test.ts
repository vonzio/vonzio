import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema, type DB } from "../db/index.js";
import { runMigrations } from "../db/migrations.js";
import { createTestDB } from "../db/test-utils.js";
import { GitProviderService, type InstallationTokenMinter } from "./git-provider-service.js";

const ENCRYPTION_KEY = "a]3Kf9$mPqR7vXw2LnB5tYhJ8cDgE0sU";

describe("GitProviderService — GitHub App installs", () => {
  let handle: DB;
  let minted: string[];
  let svc: GitProviderService;

  beforeEach(async () => {
    handle = await createTestDB();
    minted = [];
    const minter: InstallationTokenMinter = {
      getInstallationToken: async (id) => {
        minted.push(id);
        return `ghs_for_${id}`;
      },
    };
    svc = new GitProviderService(handle.db, ENCRYPTION_KEY, minter);
  });

  afterEach(async () => {
    await handle.close();
  });

  it("creates a github_app provider with no stored token", async () => {
    const p = await svc.createFromGitHubApp({ installationId: "555", accountLogin: "Fucec", userId: "u1" });
    expect(p.auth_method).toBe("github_app");
    expect(p.installation_id).toBe("555");
    expect(p.user_name).toBe("Fucec");
    expect(p.name).toBe("GitHub App (Fucec)");
    // Listing never exposes a token for app rows.
    const listed = (await svc.list("u1")).find((x) => x.id === p.id);
    expect(listed?.token).toBeUndefined();
  });

  it("mints a fresh installation token in getWithSecret", async () => {
    const p = await svc.createFromGitHubApp({ installationId: "777", accountLogin: "acme", userId: "u1" });
    const secret = await svc.getWithSecret(p.id);
    expect(secret?.token).toBe("ghs_for_777");
    expect(minted).toEqual(["777"]);
  });

  it("upserts on re-install for the same (user, installation)", async () => {
    const a = await svc.createFromGitHubApp({ installationId: "888", accountLogin: "old", userId: "u1" });
    const b = await svc.createFromGitHubApp({ installationId: "888", accountLogin: "new", userId: "u1" });
    expect(b.id).toBe(a.id); // same row, updated
    expect(b.user_name).toBe("new");
    expect((await svc.list("u1")).length).toBe(1);
  });

  it("returns no token when the app row has no minter wired", async () => {
    const noMinter = new GitProviderService(handle.db, ENCRYPTION_KEY);
    const p = await svc.createFromGitHubApp({ installationId: "999", accountLogin: "x", userId: "u1" });
    const secret = await noMinter.getWithSecret(p.id);
    expect(secret?.token).toBeUndefined();
  });

  it("still decrypts real tokens for PAT providers", async () => {
    const p = await svc.create({ name: "pat", type: "github", token: "ghp_real" });
    const secret = await svc.getWithSecret(p.id);
    expect(secret?.token).toBe("ghp_real");
  });
});

describe("the connections of an agent", () => {
  let handle: DB;
  let svc: GitProviderService;
  let n = 0;

  beforeEach(async () => {
    handle = await createTestDB();
    svc = new GitProviderService(handle.db, ENCRYPTION_KEY, {
      getInstallationToken: async () => { throw new Error("app uninstalled"); },
    });
  });
  afterEach(async () => { await handle.close(); });

  const connect = async (token: string, userId = "u1", type: "github" | "gitlab" = "github") => {
    const { id } = await svc.create({ name: token, type, token, user_name: token }, userId);
    await handle.db.update(schema.gitProviders).set({ created_at: `2026-01-0${++n % 9 + 1}` }).where(eq(schema.gitProviders.id, id));
    return id;
  };
  const addAgent = (id: string, linked: string[]) => handle.db.execute(sql`INSERT INTO profiles (id, name, slug, user_id, git_provider_id, git_provider_ids, created_at)
    VALUES (${id}, ${id}, ${id}, 'u1', ${linked[0] ?? null}, ${JSON.stringify(linked)}::jsonb, '2026-01-01')`);
  const linkedTo = async (id: string) => {
    const [row] = await handle.db.select().from(schema.profiles).where(eq(schema.profiles.id, id));
    return [row.git_provider_id, row.git_provider_ids];
  };

  it("lose one that is deleted, and keep the others", async () => {
    n = 0;
    const [a, b, c] = [await connect("a"), await connect("b"), await connect("c")];
    await addAgent("three", [a, b, c]);
    await addAgent("only", [a]);
    await addAgent("other", [b]);
    expect(await svc.delete(a)).toBe(true);
    expect(await linkedTo("three")).toEqual([b, [b, c]]);
    expect(await linkedTo("only")).toEqual([null, []]);
    expect(await linkedTo("other")).toEqual([b, [b]]);
    expect(await svc.delete(a)).toBe(false);
  });

  it("are those it is linked to, or all its owner's when none of them is left", async () => {
    n = 0;
    const [old, newer] = [await connect("old"), await connect("newer")];
    await connect("someone-else", "u2");
    expect((await svc.envFor({ user_id: "u1", git_provider_ids: [old] })).GH_TOKEN).toBe("old");
    for (const git_provider_ids of [["git_deleted"], []]) {
      const env = await svc.envFor({ user_id: "u1", git_provider_ids });
      expect([env.GH_TOKEN, env.GITHUB_TOKEN]).toEqual(["newer", "newer"]);
    }
    expect((await svc.envFor({ user_id: "u1", git_provider_ids: ["git_deleted", old, newer] })).GH_TOKEN).toBe("newer");
    expect(await svc.envFor({ user_id: null, git_provider_ids: ["git_deleted"] })).toEqual({ GITHUB_TOKEN: "", GH_TOKEN: "", GITLAB_TOKEN: "", BITBUCKET_TOKEN: "" });
  });

  it("don't stop the chat when one gives no token, and aren't replaced by another", async () => {
    n = 0;
    await connect("other-account");
    const lab = await connect("lab", "u1", "gitlab");
    const app = await svc.createFromGitHubApp({ installationId: "1", accountLogin: "acme", userId: "u1" });
    const failed: string[] = [];
    const env = await svc.envFor({ user_id: "u1", git_provider_ids: [app.id, lab] }, {}, (_err, id) => failed.push(id));
    expect([env.GITLAB_TOKEN, env.GH_TOKEN, failed]).toEqual(["lab", "", [app.id]]);
    expect((await svc.envFor({ user_id: "u1", git_provider_ids: [app.id] })).GH_TOKEN).toBe("");
  });

  it("give way to the agent's own name, and to its token only where there is no connection", async () => {
    n = 0;
    await connect("older");
    await connect("newer");
    const secrets = { GH_TOKEN: "own", GITLAB_TOKEN: "own-lab", GIT_AUTHOR_NAME: "Release Bot", OTHER: "x" };
    const env = await svc.envFor({ user_id: "u1" }, secrets);
    expect([env.GH_TOKEN, env.GITLAB_TOKEN, env.GIT_AUTHOR_NAME, env.OTHER]).toEqual(["newer", "own-lab", "Release Bot", undefined]);
    // Commits are signed by the account whose token is used.
    expect((await svc.envFor({ user_id: "u1" })).GIT_AUTHOR_NAME).toBe("newer");
  });

  it("can be deleted whatever an agent's list holds", async () => {
    const a = await connect("a");
    await addAgent("odd", [a]);
    await handle.db.execute(sql`UPDATE profiles SET git_provider_ids = 'null'::jsonb`);
    expect(await svc.delete(a)).toBe(true);
    expect(await linkedTo("odd")).toEqual([null, []]);
  });

  it("are cleaned of those deleted before (migration 43)", async () => {
    n = 0;
    const [a, b] = [await connect("a"), await connect("b")];
    await addAgent("mixed", ["git_x", b, "git_y", a]);
    await addAgent("dead", ["git_x"]);
    await addAgent("fine", [b, a]);
    await handle.db.execute(sql`DELETE FROM _migrations WHERE version >= 43`);
    await runMigrations(handle);
    expect(await linkedTo("mixed")).toEqual([b, [b, a]]);
    expect(await linkedTo("dead")).toEqual([null, []]);
    expect(await linkedTo("fine")).toEqual([b, [b, a]]);
  });
});
