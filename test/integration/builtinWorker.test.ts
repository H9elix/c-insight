import assert from "node:assert/strict";
import { before, after, describe, it } from "node:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import type { BuiltinIndexStats } from "../../src/builtin/model";
import { builtinCacheLocation } from "../../src/builtin/cachePolicy";

let temporary: string, assets: string, bundle: string;
before(async () => {
  temporary = await mkdtemp(path.join(tmpdir(), "c-insight-builtin-worker-")); assets = path.join(temporary, "assets");
  await mkdir(assets); bundle = path.join(temporary, "worker.cjs");
  await build({ entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, platform: "node", format: "cjs", outfile: bundle, logLevel: "silent",
    alias: { "web-tree-sitter": path.resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs") } });
  for (const [pkg, file] of [["web-tree-sitter", "web-tree-sitter.wasm"], ["tree-sitter-c", "tree-sitter-c.wasm"], ["tree-sitter-cpp", "tree-sitter-cpp.wasm"]]) await copyFile(path.resolve("node_modules", pkg, file), path.join(assets, file));
});
after(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

function client() {
  const worker = new Worker(bundle); let id = 0;
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  worker.on("message", message => {
    if (!message.id) return;
    const pending = waiting.get(message.id); waiting.delete(message.id);
    if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message);
  });
  worker.on("error", error => { for (const pending of waiting.values()) pending.reject(error); waiting.clear(); });
  return {
    send: (method: string, params: unknown): Promise<{ result: any; stats: BuiltinIndexStats }> => {
      const key = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(key); reject(new Error(`Worker timed out: ${method}`)); }, 20000);
        waiting.set(key, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
        worker.postMessage({ id: key, method, params });
      });
    },
    stop: () => worker.terminate(),
  };
}

describe("bundled Tree-sitter worker and persistent index", () => {
  it("persists disk models, reuses warm snapshots, isolates dirty buffers and reconciles deletions", async () => {
    const source = path.join(temporary, "persistent.c"), cacheFile = path.join(temporary, "index.gz");
    const uri = pathToFileURL(source).href;
    await writeFile(source, "int disk_value;\nvoid run(void) { disk_value++; }\n");
    const sync = { key: "fixture", maximumBytes: 16 * 1024 * 1024, maximumFileSize: 1024 * 1024, files: [{ uri, path: source }] };
    const query = (word: string, documents: any[] = [], openUris: string[] = []) => ({ method: "workspace/symbol", params: { query: word }, maximumFileSize: 1024 * 1024, documents, openUris });
    let connection = client();
    try {
      await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
      const cold = await connection.send("sync", sync);
      assert.equal(cold.stats.parsed, 1); assert.equal(cold.stats.cacheSaved, true);
      assert((await readFile(cacheFile)).length > 0);
      const dirty = [{ uri, text: "int unsaved_value;\n" }];
      assert.equal((await connection.send("query", query("unsaved_value", dirty, [uri]))).result.length, 1);
      assert.equal((await connection.send("query", query("disk_value", [], [uri]))).result.length, 0);
      assert.equal((await connection.send("query", query("disk_value"))).result.length, 1, "Closing the dirty buffer restores disk contents");
      await connection.send("query", query("unsaved_value", dirty, [uri]));
    } finally { await connection.stop(); }
    await utimes(cacheFile, new Date(1000000000), new Date(1000000000));
    connection = client();
    try {
      const initialized = await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
      assert.equal(initialized.stats.cacheLoaded, true);
      const warm = await connection.send("sync", sync);
      assert.equal(warm.stats.parsed, 0); assert.equal(warm.stats.reused, 1);
      assert.equal((await stat(cacheFile)).mtimeMs, 1000000000, "An unchanged warm index must not rewrite the complete snapshot");
      assert.equal((await connection.send("query", query("unsaved_value"))).result.length, 0, "Dirty buffer was not persisted");
      assert.equal((await connection.send("query", query("disk_value"))).result.length, 1);
      await writeFile(source, "int replacement;\n");
      assert.equal((await connection.send("sync", sync)).stats.parsed, 1);
      assert.equal((await connection.send("query", query("disk_value"))).result.length, 0);
      await connection.send("sync", { ...sync, files: [] });
      assert.equal((await connection.send("query", query("replacement"))).result.length, 0);
    } finally { await connection.stop(); }
  });

  it("keeps function-like macro priority in cold, warm and dirty-buffer worker queries", async () => {
    const source = path.join(temporary, "macro-shadow.c"), uri = pathToFileURL(source).href, cacheFile = path.join(temporary, "macro-shadow.gz");
    const text = "#define TRACE(x) sink(x)\nvoid a(void) { TRACE(1); }\nvoid b(void) { int TRACE = 0; TRACE(2); TRACE++; }\n";
    await writeFile(source, text);
    const sync = { key: "macro-shadow", files: [{ uri, path: source }], maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    const invocation = { line: 2, character: text.split("\n")[2].indexOf("TRACE(2)") };
    for (const warm of [false, true]) {
      const connection = client();
      const query = (method: string, position = invocation, documents: any[] = []) => connection.send("query", {
        method, params: { textDocument: { uri }, position, context: { includeDeclaration: false } }, documents, openUris: [uri], maximumFileSize: 1024,
      });
      try {
        assert.equal((await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes })).stats.cacheLoaded, warm);
        const indexed = await connection.send("sync", sync); assert.equal(indexed.stats.reused, warm ? 1 : 0);
        assert.equal((await query("textDocument/definition")).result[0].range.start.line, 0);
        assert.equal((await query("textDocument/references", { line: 0, character: 8 })).result.length, 2);
        const dirty = text.replace("TRACE(2)", "TRACE(3)");
        assert.equal((await query("textDocument/definition", invocation, [{ uri, text: dirty }])).result[0].range.start.line, 0);
      } finally { await connection.stop(); }
    }
  });

  it("rebuilds a damaged snapshot and explicitly reports excluded-size, non-UTF8 and budget skips", async () => {
    const source = path.join(temporary, "budget.c"), invalid = path.join(temporary, "invalid.c"), cacheFile = path.join(temporary, "damaged.gz");
    await writeFile(cacheFile, "not a snapshot"); await writeFile(source, "int candidate;\n"); await writeFile(invalid, Buffer.from([0xff, 0xfe, 0x80]));
    const connection = client();
    const files = [source, invalid].map(file => ({ uri: pathToFileURL(file).href, path: file }));
    try {
      assert.equal((await connection.send("initialize", { assets, cacheFile, maximumBytes: 1024 * 1024 })).stats.cacheLoaded, false);
      const budget = await connection.send("sync", { files, key: "budget", maximumBytes: 1, maximumFileSize: 1024 });
      assert.equal(budget.stats.files, 0); assert.equal(budget.stats.skipped, 2);
      const size = await connection.send("sync", { files: [files[0]], key: "size", maximumBytes: 1024 * 1024, maximumFileSize: 1 });
      assert.equal(size.stats.skipped, 1); assert.equal(size.stats.files, 0);
    } finally { await connection.stop(); }
  });

  it("switches project cache targets, migrates a real snapshot, and retains queries in memory when persistence fails", async () => {
    const root = path.join(temporary, "project"); await mkdir(root);
    const source = path.join(root, "source.c"), uri = pathToFileURL(source).href;
    await writeFile(source, "int project_symbol;\n");
    const sync = { key: "project-key", maximumBytes: 1024 * 1024, maximumFileSize: 1024, files: [{ uri, path: source }] };
    const old = path.join(temporary, "legacy.gz"), location = builtinCacheLocation([{ uri: pathToFileURL(root).href, fsPath: root }]);
    let connection = client();
    try {
      await connection.send("initialize", { assets, cacheFile: old, maximumBytes: sync.maximumBytes });
      await connection.send("sync", sync);
    } finally { await connection.stop(); }
    connection = client();
    try {
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes });
      const migrated = await connection.send("sync", { ...sync, ...location, legacyCacheFile: old });
      assert.equal(migrated.stats.parsed, 0); assert.equal(migrated.stats.reused, 1); assert.equal(migrated.stats.cacheMigrated, true);
      assert.equal(migrated.stats.cacheFile, location.cacheFile); await assert.rejects(stat(old), { code: "ENOENT" });
      const query = { method: "workspace/symbol", params: { query: "project_symbol" }, documents: [], openUris: [], maximumFileSize: 1024 };
      const blocked = path.join(temporary, "blocked"); await writeFile(blocked, "file, not directory");
      const memory = await connection.send("sync", { ...sync, cacheFile: path.join(blocked, "index.gz") });
      assert.equal(memory.stats.cacheMode, "memory"); assert.match(memory.stats.cacheWarning!, /memory only/);
      assert.equal((await connection.send("query", query)).result.length, 1);
      const restored = await connection.send("sync", { ...sync, ...location });
      assert.equal(restored.stats.reused, 1); assert.equal(restored.stats.cacheMode, "project");
      assert.equal(restored.stats.cacheWarning, undefined);
      const noFolder = await connection.send("sync", { ...sync, cacheFile: undefined, memoryReason: "No project; memory only." });
      assert.equal(noFolder.stats.cacheFile, undefined); assert.equal(noFolder.stats.cacheSaved, false);
      assert.equal((await connection.send("query", query)).result.length, 1);
    } finally { await connection.stop(); }
  });
});
