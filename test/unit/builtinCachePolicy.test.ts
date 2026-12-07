import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as path from "node:path";
import { builtinCacheLocation, discoverWithoutBuiltinCache, isBuiltinCacheEvent, isBuiltinCachePath } from "../../src/builtin/cachePolicy";

describe("project-local source index policy", () => {
  const first = { uri: "file:///project", fsPath: path.resolve("/project") }, second = { uri: "file:///library", fsPath: path.resolve("/library") };
  it("uses the first project and distinguishes workspace roots without depending on private storage", () => {
    const single = builtinCacheLocation([first]), multiple = builtinCacheLocation([first, second]);
    assert.equal(path.dirname(single.cacheFile!), path.join(first.fsPath, ".c-insight/index"));
    assert.match(path.basename(single.cacheFile!), /^builtin-[a-f0-9]{64}\.json\.gz$/);
    assert.equal(path.dirname(multiple.cacheFile!), path.dirname(single.cacheFile!));
    assert.notEqual(single.cacheFile, multiple.cacheFile);
    assert.deepEqual(multiple, builtinCacheLocation([first, second]));
    assert.equal(builtinCacheLocation([second, first]).projectRoot, second.fsPath);
  });
  it("uses memory without a local first folder, even when another local folder exists", () => {
    for (const roots of [[], [{ uri: "virtual:/project" }], [{ uri: "virtual:/project" }, second]]) {
      const result = builtinCacheLocation(roots);
      assert.equal(result.cacheFile, undefined); assert.match(result.memoryReason!, /memory only/);
    }
  });
  it("hides only the internal index subtree and ignores its container events", () => {
    for (const file of [".c-insight/index", "/project/.c-insight/index/a.gz", "C:\\project\\.c-insight\\index\\a.tmp", "/p/nested/.c-insight/index/example.c"]) assert(isBuiltinCachePath(file));
    for (const file of [".c-insight/config.json", ".c-insight/indexing/source.c", "other.c-insight/index/a.gz"]) assert(!isBuiltinCachePath(file));
    assert(!isBuiltinCachePath("/project/.c-insight")); assert(isBuiltinCacheEvent("/project/.c-insight"));
  });
  it("does not let cache entries consume the project-file limit or lose cancellation", async () => {
    const cache = Array.from({ length: 8 }, (_, index) => ({ path: `/p/.c-insight/index/${index}.gz` }));
    const source = ["a.c", "b.c", "c.c"].map(file => ({ path: `/p/${file}` })), limits: number[] = [];
    const result = await discoverWithoutBuiltinCache(2, async limit => { limits.push(limit); return [...cache, ...source].slice(0, limit); }, () => false);
    assert.deepEqual(result, source); assert(limits.length > 1);
    assert.deepEqual(await discoverWithoutBuiltinCache(2, async () => { throw new Error("must not scan"); }, () => true), []);
    assert.deepEqual(await discoverWithoutBuiltinCache(5, async limit => [...cache, ...source].slice(0, limit), () => false), source);
  });
});
