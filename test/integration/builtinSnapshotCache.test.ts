import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { builtinCacheLocation } from "../../src/builtin/cachePolicy";
import { SnapshotCache } from "../../src/builtin/snapshotCache";
import { BUILTIN_SCHEMA } from "../../src/builtin/model";

let temporary: string;
const maximum = 1024 * 1024;
const json = (key = "fixture") => JSON.stringify({ schema: BUILTIN_SCHEMA, key, files: [] });
const stream = (key = "fixture") => async function* () { yield json(key); };
before(async () => { temporary = await mkdtemp(join(tmpdir(), "c-insight-project-cache-")); });
after(async () => { await rm(temporary, { recursive: true, force: true }); });
async function fixture(name: string) {
  const root = join(temporary, name); await mkdir(root);
  return builtinCacheLocation([{ uri: `file:///${name}`, fsPath: root }]);
}

describe("project-local snapshot persistence without legacy compatibility", () => {
  it("CI-REG-065: bounds inflated data and measures actual models across escaped UTF-8 chunk boundaries", async () => {
    const location = await fixture("transport");
    await mkdir(join(location.projectRoot!, ".c-insight/index"), { recursive: true });
    const key = '["\\"]]', uri = "file:///test.c";
    const model = { uri, strings: ['中文😀[\\"]],'.repeat(9000)], symbols: [], occurrences: [], scopes: [] };
    const budget = Buffer.byteLength(JSON.stringify(model));
    const file = location.cacheFile!;
    const valid = JSON.stringify({ schema: BUILTIN_SCHEMA, key, files: [[uri, { modelBytes: 1, model }]] });
    await writeFile(file, gzipSync(valid));
    const cache = new SnapshotCache(location);
    assert.equal((await cache.load(budget, key))?.files[0][1].modelBytes, budget);
    assert.equal(await cache.load(budget - 1, key), undefined);
    assert.equal(cache.status.cacheSaved, false);
    for (const malformed of [valid.slice(0, -1), valid.replace('"modelBytes":1', '"modelBytes":1,"extra":"' + "x".repeat(2 * maximum) + '"')]) {
      await writeFile(file, gzipSync(malformed));
      assert.equal(await cache.load(budget, key), undefined);
    }
  });
  it("ignores old project/private snapshots and preserves neighboring state", async () => {
    const location = await fixture("fresh"), privateFile = join(temporary, "tree-sitter-index.json.gz"), history = join(temporary, "history.json");
    const directory = join(location.projectRoot!, ".c-insight/index"); await mkdir(directory, { recursive: true });
    const old = join(directory, "tree-sitter-old.json.gz"), oldBytes = gzipSync(json());
    await writeFile(old, oldBytes); await writeFile(privateFile, oldBytes); await writeFile(history, "untouched");
    const cache = new SnapshotCache(location); assert.equal(await cache.load(maximum, "fixture"), undefined);
    await cache.save(true, stream());
    assert.equal(cache.status.cacheSaved, true); assert.equal(cache.status.cacheMode, "project");
    assert.deepEqual(await readFile(old), oldBytes); assert.deepEqual(await readFile(privateFile), oldBytes);
    assert.equal(await readFile(history, "utf8"), "untouched");
    assert.equal(gunzipSync(await readFile(location.cacheFile!)).toString(), json());
    assert.equal(await readFile(join(directory, ".gitignore"), "utf8"), "*\n");
    if (process.platform !== "win32") assert.equal((await stat(location.cacheFile!)).mode & 0o777, 0o600);
  });
  it("retains the selected snapshot and cleans its own temporary file when writing fails", async () => {
    const location = await fixture("failure"), cache = new SnapshotCache(location);
    await cache.save(true, stream()); const before = await readFile(location.cacheFile!);
    await cache.save(true, async function* () { yield "{"; throw new Error("injected write failure"); });
    assert.equal(cache.status.cacheMode, "memory"); assert.equal(cache.status.cacheSaved, false); assert.match(cache.status.cacheWarning!, /memory only/);
    assert.deepEqual(await readFile(location.cacheFile!), before);
    assert(!(await readdir(join(location.projectRoot!, ".c-insight/index"))).some(file => file.endsWith(".tmp")));
    await cache.save(true, stream()); assert.equal(cache.status.cacheSaved, true); assert.equal(cache.status.cacheWarning, undefined);
  });
  for (const legacy of ["v4-encoding", "v5-subscript", "v6-ownership"]) it(`replaces ${legacy} only after a successful rebuild (CI-REG-063)`, async () => {
    const location = await fixture(legacy);
    await mkdir(join(location.projectRoot!, ".c-insight/index"), { recursive: true });
    const old = gzipSync(JSON.stringify({ schema: `c-insight-builtin-${legacy}-c0.24.1-cpp0.23.4`, key: "fixture", files: [] }));
    await writeFile(location.cacheFile!, old);
    const cache = new SnapshotCache(location);
    assert.equal(await cache.load(maximum, "fixture"), undefined);
    assert.equal(await cache.save(true, async function* () { throw new Error("disk full"); }), undefined);
    assert.deepEqual(await readFile(location.cacheFile!), old);
    assert.equal(await cache.save(true, stream()), "upgraded");
    assert.equal(await cache.save(true, stream()), undefined);
    const warm = new SnapshotCache(location);
    assert.equal((await warm.load(maximum, "fixture"))?.schema, BUILTIN_SCHEMA);
    assert.equal(await warm.save(false, stream()), undefined);
  });

  it("rejects the old schema even if an old snapshot is copied under the new filename", async () => {
    const location = await fixture("old-schema"), oldBytes = gzipSync(JSON.stringify({ schema: "c-insight-tree-sitter-v4-encoding-c0.24.1-cpp0.23.4", key: "fixture", files: [] }));
    await mkdir(join(location.projectRoot!, ".c-insight/index"), { recursive: true }); await writeFile(location.cacheFile!, oldBytes);
    assert.equal(await new SnapshotCache(location).load(maximum, "fixture"), undefined);
    assert.deepEqual(await readFile(location.cacheFile!), oldBytes, "Reading incompatible data must not delete it");
  });
  it("rebuilds corrupt/incompatible caches and never rewrites existing ignore rules", async () => {
    const location = await fixture("rebuild"); await mkdir(join(location.projectRoot!, ".c-insight/index"), { recursive: true });
    await writeFile(location.cacheFile!, "damaged"); await writeFile(join(location.projectRoot!, ".c-insight/index/.gitignore"), "custom\n");
    const cache = new SnapshotCache(location); assert.equal(await cache.load(maximum, "fixture"), undefined);
    await cache.save(true, stream());
    assert.equal(await readFile(join(location.projectRoot!, ".c-insight/index/.gitignore"), "utf8"), "custom\n");
    assert.equal(await new SnapshotCache(location).load(maximum, "different-workspace"), undefined);
    await writeFile(location.cacheFile!, gzipSync(JSON.stringify({ schema: "c-insight-tree-sitter-v3-c0.24.1-cpp0.23.4", key: "fixture", files: [] })));
    assert.equal(await new SnapshotCache(location).load(maximum, "fixture"), undefined, "Snapshots without encoding metadata require rebuilding");
  });
  it("falls back to memory for an unwritable directory without touching private storage", async () => {
    // A regular file in place of the directory fails consistently even under privileged test users.
    const location = await fixture("unwritable"), old = join(temporary, "unwritable-old.gz");
    await writeFile(join(location.projectRoot!, ".c-insight"), "not a directory"); await writeFile(old, gzipSync(json()));
    const cache = new SnapshotCache(location); assert.equal(await cache.load(maximum, "fixture"), undefined);
    await cache.save(true, stream());
    assert.equal(cache.status.cacheMode, "memory"); assert.match(cache.status.cacheWarning!, /memory only/); assert(await stat(old));
    const memory = new SnapshotCache({ memoryReason: "No project; memory only." });
    assert.equal(await memory.load(maximum), undefined); await memory.save(true, stream());
    assert.equal(memory.status.cacheFile, undefined); assert.equal(memory.status.cacheSaved, false); assert(await stat(old));
  });
  it("uses unique atomic temporary files for concurrent writers and does not remove unrelated files", async () => {
    const location = await fixture("concurrent"), a = new SnapshotCache(location), b = new SnapshotCache(location);
    await Promise.all([a.save(true, stream("a")), b.save(true, stream("b"))]);
    assert(a.status.cacheSaved); assert(b.status.cacheSaved);
    const saved = await new SnapshotCache(location).load(maximum); assert(saved && ["a", "b"].includes(saved.key));
    assert(!(await readdir(join(location.projectRoot!, ".c-insight/index"))).some(file => file.endsWith(".tmp")));
  });
  it("handles permission-denied writes as memory-only without deleting the legacy cache", async context => {
    const location = await fixture("permission"), old = join(temporary, "permission-old.gz"); await writeFile(old, gzipSync(json()));
    const cache = new SnapshotCache(location); await cache.load(maximum, "fixture");
    const denied = context.mock.method(fsPromises, "mkdir", async () => { throw Object.assign(new Error("Permission denied"), { code: "EACCES" }); });
    try {
      await cache.save(true, stream());
      assert.equal(cache.status.cacheMode, "memory"); assert.equal(cache.status.cacheSaved, false);
      assert.match(cache.status.cacheWarning!, /memory only/); assert(await stat(old));
    } finally { denied.mock.restore(); }
    await cache.save(true, stream()); assert.equal(cache.status.cacheSaved, true);
  });
  it("retains the previous snapshot and legacy cache when an active write is superseded", async () => {
    const location = await fixture("superseded"), old = join(temporary, "superseded-old.gz");
    const initial = new SnapshotCache(location); await initial.save(true, stream("previous"));
    await writeFile(old, gzipSync(json("previous")));
    const cache = new SnapshotCache(location); await cache.load(maximum, "previous");
    let current = true;
    await cache.save(true, async function* () { yield json("obsolete"); current = false; }, () => current);
    assert.equal(gunzipSync(await readFile(location.cacheFile!)).toString(), json("previous"));
    assert(await stat(old)); assert(!(await readdir(join(location.projectRoot!, ".c-insight/index"))).some(file => file.endsWith(".tmp")));
    await cache.save(true, stream("latest"));
    assert.equal(gunzipSync(await readFile(location.cacheFile!)).toString(), json("latest"));
    assert.equal(gunzipSync(await readFile(old)).toString(), json("previous"));
  });

  it("refuses a symlinked cache container rather than writing outside the project", { skip: process.platform === "win32" }, async () => {
    const location = await fixture("symlink"), outside = join(temporary, "outside"); await mkdir(outside);
    await symlink(outside, join(location.projectRoot!, ".c-insight"));
    const cache = new SnapshotCache(location); await cache.load(maximum); await cache.save(true, stream());
    assert.equal(cache.status.cacheMode, "memory"); assert.deepEqual(await readdir(outside), []);
  });
});
