import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { DB } from "../db/index.js";
import { createTestDB } from "../db/test-utils.js";
import { makePluginStorage } from "./storage.js";

// Real-DB integration test (no mocking), on the real migrations.
let handle: DB;

beforeAll(async () => {
  handle = await createTestDB();
});
afterAll(async () => {
  await handle.close();
});

describe("makePluginStorage", () => {
  it("round-trips typed values and returns null for a missing key", async () => {
    const kv = makePluginStorage(handle, "hello");
    expect(await kv.get("nope")).toBeNull();
    await kv.set("greeting", { text: "hi", n: 3 });
    expect(await kv.get<{ text: string; n: number }>("greeting")).toEqual({ text: "hi", n: 3 });
  });

  it("upserts on repeated set", async () => {
    const kv = makePluginStorage(handle, "hello");
    await kv.set("k", "v1");
    await kv.set("k", "v2");
    expect(await kv.get("k")).toBe("v2");
  });

  it("delete removes a key", async () => {
    const kv = makePluginStorage(handle, "hello");
    await kv.set("d", 1);
    await kv.delete("d");
    expect(await kv.get("d")).toBeNull();
  });

  it("list returns keys, optionally filtered by literal prefix", async () => {
    const kv = makePluginStorage(handle, "lister");
    await kv.set("a:1", 1);
    await kv.set("a:2", 2);
    await kv.set("b:1", 3);
    const all = await kv.list();
    expect(all.map((r) => r.key).sort()).toEqual(["a:1", "a:2", "b:1"]);
    const aOnly = await kv.list("a:");
    expect(aOnly.map((r) => r.key).sort()).toEqual(["a:1", "a:2"]);
  });

  it("isolates keys by plugin_id", async () => {
    const alpha = makePluginStorage(handle, "alpha");
    const beta = makePluginStorage(handle, "beta");
    await alpha.set("shared", "from-alpha");
    await beta.set("shared", "from-beta");
    expect(await alpha.get("shared")).toBe("from-alpha");
    expect(await beta.get("shared")).toBe("from-beta");
    // alpha cannot see beta's keys via list
    const alphaKeys = (await alpha.list()).map((r) => r.key);
    expect(alphaKeys).toEqual(["shared"]);
  });

  it("treats LIKE metacharacters in the prefix literally", async () => {
    const kv = makePluginStorage(handle, "meta");
    await kv.set("50%off", 1);
    await kv.set("50abc", 2);
    const res = await kv.list("50%");
    expect(res.map((r) => r.key)).toEqual(["50%off"]);
  });
});
