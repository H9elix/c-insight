import assert from "node:assert/strict";
import { before, after, describe, it } from "node:test";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import iconv from "iconv-lite";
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

function client(bundlePath = bundle) {
  const worker = new Worker(bundlePath); let id = 0, paused = false;
  let pauseObserver: (() => void) | undefined;
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  worker.on("message", message => {
    if (message.snapshotPaused) { paused = true; pauseObserver?.(); }
    if (!message.id) return;
    const pending = waiting.get(message.id); waiting.delete(message.id);
    if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message);
  });
  worker.on("error", error => { for (const pending of waiting.values()) pending.reject(error); waiting.clear(); });
  const send = (method: string, params: unknown): Promise<{ result: any; stats: BuiltinIndexStats }> => {
      const key = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(key); reject(new Error(`Worker timed out: ${method}`)); }, 20000);
        waiting.set(key, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
        worker.postMessage({ id: key, method, params });
      });
  };
  return { send,
    waitForSnapshotPause: () => new Promise<void>((resolve, reject) => {
      if (paused) { resolve(); return; }
      const timer = setTimeout(() => reject(new Error("Snapshot pause timed out")), 15000);
      pauseObserver = () => { clearTimeout(timer); resolve(); };
    }),
    releaseSnapshot: () => worker.postMessage({ releaseSnapshot: true }),
    stop: async () => { await send("flush", {}).catch(() => undefined); return worker.terminate(); },
  };
}

describe("bundled Tree-sitter worker and persistent index", () => {
  it("indexes unopened GBK macro headers and rechecks encoding policy without source changes", async () => {
    const header = path.join(temporary, "encoded-guard.h"), source = path.join(temporary, "encoded-caller.c");
    const headerText = "/* 中文注释：检查参数并返回错误，保留原始编码。 */\r\n#define CI_ASSERT_RET(c, r) if (!(c)) return (r)\r\n";
    const sourceText = '/* 中文注释：测试跨文件宏查询。 */\r\n#include "encoded-guard.h"\r\nint caller(int n) { CI_ASSERT_RET(n, -1); return n; }\r\n';
    await writeFile(header, iconv.encode(headerText, "gbk")); await writeFile(source, iconv.encode(sourceText, "gbk"));
    const files = [header, source].map(file => ({ uri: pathToFileURL(file).href, path: file }));
    const options = { encoding: "gbk", autoGuessEncoding: false, candidateGuessEncodings: [] };
    const sync = { key: "encoded", maximumBytes: 1024 * 1024, maximumFileSize: 1024 * 1024 };
    const cacheFile = path.join(temporary, "encoded.gz");
    const query = (connection: ReturnType<typeof client>, method: string, params: any) => connection.send("query", { method, params, documents: [], openUris: [] });
    for (const warm of [false, true]) {
      const connection = client();
      try {
        await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
        const indexed = await connection.send("sync", { ...sync, files: files.map(file => ({ ...file, encodingPolicy: options })) });
        assert.equal(indexed.stats.files, 2); assert.equal(indexed.stats.skipped, 0); assert.equal(indexed.stats.parsed, warm ? 0 : 2);
        assert.deepEqual(indexed.stats.encodings, { gbk: 2 });
        const params = { textDocument: { uri: files[1].uri }, position: { line: 2, character: sourceText.split("\r\n")[2].indexOf("CI_ASSERT_RET") }, context: { includeDeclaration: false } };
        const definitions = await query(connection, "textDocument/definition", params);
        assert.equal(definitions.result[0].uri, files[0].uri); assert.equal(definitions.result[0].range.start.line, 1);
        assert.equal((await query(connection, "textDocument/references", params)).result.length, 1);
        const roots = (await query(connection, "textDocument/prepareCallHierarchy", params)).result;
        const callers = (await query(connection, "callHierarchy/incomingCalls", { item: roots[0] })).result;
        assert.equal(callers[0].from.name, "caller"); assert.equal(callers[0].fromRanges[0].start.character, params.position.character);
        if (!warm) continue;
        const wrong = await connection.send("sync", { ...sync, files });
        assert.equal(wrong.stats.files, 0); assert.equal(wrong.stats.skipped, 2);
        assert.deepEqual(wrong.stats.skipReasons, { encoding: 2 }); assert.deepEqual(wrong.stats.encodings, {});
        const detected = await connection.send("sync", { ...sync, files: files.map(file => ({ ...file, encodingPolicy: { ...options, encoding: "utf8", autoGuessEncoding: true, candidateGuessEncodings: ["utf8", "gbk"] } })) });
        assert.equal(detected.stats.files, 2); assert.equal(detected.stats.skipped, 0);
        assert.equal(detected.stats.guessedFiles, 2);
        assert.equal((await query(connection, "textDocument/references", params)).result.length, 1);
      } finally { await connection.stop(); }
    }
  });

  it("keeps UTF-16 positions, incremental metadata and skip reasons for mixed encodings", async () => {
    const text = "/* 中文𠀀 */ int ci_value;\r\n/* 中文𠀀 */ void use(void) { ci_value++; }\r\n";
    const files = [];
    for (const encoding of ["utf8", "gb18030", "utf16le", "utf16be"]) {
      const source = path.join(temporary, `mixed-${encoding}.c`);
      await writeFile(source, iconv.encode(text, encoding, { addBOM: encoding.startsWith("utf16") }));
      files.push({ uri: pathToFileURL(source).href, path: source, encodingPolicy: { encoding, autoGuessEncoding: false, candidateGuessEncodings: [] } });
    }
    const invalid = path.join(temporary, "mixed-invalid.c"), binary = path.join(temporary, "mixed-binary.c"), large = path.join(temporary, "mixed-large.c");
    await writeFile(invalid, Buffer.from([0xc3])); await writeFile(binary, Buffer.from([0, 0, 1, 2])); await writeFile(large, "x".repeat(2048));
    const extras = [invalid, binary, large, path.join(temporary, "mixed-missing.c")].map(file => ({ uri: pathToFileURL(file).href, path: file }));
    const connection = client(), sync = { key: "mixed", maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    try {
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes });
      const cold = await connection.send("sync", { ...sync, files: [...files, ...extras] });
      assert.equal(cold.stats.files, 4); assert.deepEqual(cold.stats.skipReasons, { encoding: 1, binary: 1, size: 1, read: 1 });
      for (const file of files) {
        const params = { textDocument: { uri: file.uri }, position: { line: 1, character: text.split("\r\n")[1].indexOf("ci_value") } };
        const result = await connection.send("query", { method: "textDocument/definition", params, documents: [], openUris: [] });
        const own = result.result.find((location: any) => location.uri === file.uri);
        assert.equal(own.range.start.character, text.indexOf("ci_value"));
      }
      await writeFile(files[1].path, iconv.encode(text + "int saved_gbk;\r\n", "gb18030"));
      const saved = await connection.send("sync", { ...sync, mode: "incremental", files: [files[1]] });
      assert.equal(saved.stats.checked, 1); assert.equal(saved.stats.parsed, 1); assert.equal(saved.stats.reused, 3);
      assert.equal(saved.stats.encodings?.gb18030, 1);
      const removed = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [files[1].uri] });
      assert.equal(removed.stats.encodings?.gb18030, undefined);
      const limited = await connection.send("sync", { ...sync, key: "new-budget", maximumBytes: 1, files });
      assert.equal(limited.stats.skipReasons?.budget, 4); assert.deepEqual(limited.stats.encodings, {});
    } finally { await connection.stop(); }
  });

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
      assert.equal(cold.stats.parsed, 1); assert.equal(cold.stats.cacheSaved, false); assert.equal(cold.stats.persistence, "pending");
      assert.equal((await connection.send("flush", {})).stats.cacheSaved, true);
      const duplicate = await connection.send("sync", { ...sync, mode: "incremental" });
      assert.equal(duplicate.stats.checked, 1); assert.equal(duplicate.stats.parsed, 0);
      assert.equal(duplicate.stats.cacheSaved, true); assert.equal(duplicate.stats.persistence, "idle");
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
      assert.equal(migrated.stats.parsed, 0); assert.equal(migrated.stats.reused, 1);
      assert.equal((await connection.send("flush", {})).stats.cacheMigrated, true);
      assert.equal(migrated.stats.cacheFile, location.cacheFile); await assert.rejects(stat(old), { code: "ENOENT" });
      const query = { method: "workspace/symbol", params: { query: "project_symbol" }, documents: [], openUris: [], maximumFileSize: 1024 };
      const blocked = path.join(temporary, "blocked"); await writeFile(blocked, "file, not directory");
      await connection.send("sync", { ...sync, cacheFile: path.join(blocked, "index.gz") });
      const memory = await connection.send("flush", {});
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

  it("checks only changed files, incrementally reconciles creates/deletes/renames and persists the latest disk generation", async () => {
    const root = path.join(temporary, "incremental"); await mkdir(root);
    const files: Array<{ uri: string; path: string }> = [];
    for (let i = 0; i < 100; i++) {
      const file = path.join(root, `${i}.c`);
      await writeFile(file, `${i === 0 ? "int shared;\n" : ""}void use_${i}(void) { shared++; }\n`);
      files.push({ uri: pathToFileURL(file).href, path: file });
    }
    const cacheFile = path.join(root, "index.gz"), sync = { key: "incremental", maximumBytes: 16 * 1024 * 1024, maximumFileSize: 1024 };
    let connection = client();
    const query = (word: string, documents: any[] = []) => ({ method: "workspace/symbol", params: { query: word }, documents, openUris: documents.map(document => document.uri), maximumFileSize: 1024 });
    try {
      await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
      const cold = await connection.send("sync", { ...sync, files }); assert.equal(cold.stats.checked, 100);
      assert.equal(cold.stats.persistence, "pending");
      await writeFile(files[50].path, "void renamed_50(void) { shared++; shared++; }\n");
      const update = await connection.send("sync", { ...sync, mode: "incremental", files: [files[50]] });
      assert.equal(update.stats.checked, 1); assert.equal(update.stats.parsed, 1); assert.equal(update.stats.reused, 99);
      assert.equal(update.stats.updateMode, "incremental"); assert.equal(update.stats.cacheSaved, false);
      assert.equal((await connection.send("query", query("use_50"))).result.length, 0);
      assert.equal((await connection.send("query", query("renamed_50"))).result.length, 1);
      const references = await connection.send("query", { method: "textDocument/references", params: { textDocument: { uri: files[0].uri }, position: { line: 0, character: 4 }, context: { includeDeclaration: false } }, documents: [], openUris: [] });
      assert.equal(references.result.length, 101);
      await rm(files[20].path);
      const deleted = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [files[20].uri] });
      assert.equal(deleted.stats.checked, 0); assert.equal(deleted.stats.files, 99);
      assert.equal((await connection.send("query", query("use_20"))).result.length, 0);
      const movedPath = path.join(root, "moved.c"), moved = { uri: pathToFileURL(movedPath).href, path: movedPath };
      await rename(files[30].path, moved.path);
      const renamed = await connection.send("sync", { ...sync, mode: "incremental", files: [moved], deleted: [files[30].uri] });
      assert.equal(renamed.stats.checked, 1); assert.equal(renamed.stats.files, 99);
      assert.equal((await connection.send("query", query("use_30"))).result[0].location.uri, moved.uri);
      const dirty = [{ uri: files[50].uri, text: "int unsaved_symbol;\n" }];
      assert.equal((await connection.send("query", query("unsaved_symbol", dirty))).result.length, 1);
      assert.equal((await connection.send("flush", {})).stats.cacheSaved, true);
      const snapshot = JSON.parse(gunzipSync(await readFile(cacheFile)).toString());
      assert.equal(snapshot.files.length, 99); assert(snapshot.files.every(([uri]: [string]) => uri !== files[20].uri && uri !== files[30].uri));
    } finally { await connection.stop(); }
    connection = client();
    try {
      assert.equal((await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes })).stats.cacheLoaded, true);
      const moved = { uri: pathToFileURL(path.join(root, "moved.c")).href, path: path.join(root, "moved.c") };
      const warm = await connection.send("sync", { ...sync, files: [...files.filter((_, i) => i !== 20 && i !== 30), moved] });
      assert.equal(warm.stats.parsed, 0); assert.equal(warm.stats.reused, 99);
      assert.equal((await connection.send("query", query("unsaved_symbol"))).result.length, 0);
      assert.equal((await connection.send("query", query("renamed_50"))).result.length, 1);
      await writeFile(files[50].path, "x".repeat(2048));
      const oversized = await connection.send("sync", { ...sync, mode: "incremental", files: [files[50]] });
      assert.equal(oversized.stats.skipped, 1); assert.equal((await connection.send("query", query("renamed_50"))).result.length, 0);
    } finally { await connection.stop(); }
  });

  it("answers current queries while persistence is paused and rejects the obsolete snapshot generation", async () => {
    const slowBundle = path.join(temporary, "paused-worker.cjs");
    await build({ entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, platform: "node", format: "cjs", outfile: slowBundle, logLevel: "silent",
      alias: { "web-tree-sitter": path.resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs") }, plugins: [{ name: "pause-persistence", setup(builder) {
        builder.onLoad({ filter: /(?:indexWorker|snapshotCache)\.ts$/ }, async args => {
          let source = await readFile(args.path, "utf8");
          if (args.path.endsWith("indexWorker.ts")) source = source.replace('parentPort?.on("message", (message: WorkerMessage) => {', 'parentPort?.on("message", (message: WorkerMessage) => { if ((message as any).releaseSnapshot) return;');
          else {
            source = 'import { parentPort as fixturePort } from "node:worker_threads";\nlet firstFixtureWrite = true; let releaseFixture!: () => void;\nconst fixtureGate = new Promise<void>(resolve => { releaseFixture = resolve; });\nfixturePort?.on("message", message => { if (message.releaseSnapshot) releaseFixture(); });\n' + source;
            const anchor = 'await pipeline(Readable.from(snapshot()), createGzip(), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));';
            assert(source.includes(anchor));
            source = source.replace(anchor, anchor + '\nif (firstFixtureWrite) { firstFixtureWrite = false; fixturePort?.postMessage({snapshotPaused: true}); await fixtureGate; }');
          }
          return { contents: source, loader: "ts" };
        });
      } }] });
    const source = path.join(temporary, "paused.c"), uri = pathToFileURL(source).href, cacheFile = path.join(temporary, "paused.gz");
    await writeFile(source, "int first_generation;\n");
    const connection = client(slowBundle), sync = { key: "paused", maximumBytes: 1024 * 1024, maximumFileSize: 1024, files: [{ uri, path: source }] };
    try {
      await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
      await connection.send("sync", sync); await connection.waitForSnapshotPause();
      await writeFile(source, "int latest_generation;\n");
      await connection.send("sync", { ...sync, mode: "incremental" });
      const current = await connection.send("query", { method: "workspace/symbol", params: { query: "latest_generation" }, documents: [], openUris: [] });
      assert.equal(current.result.length, 1, "A paused writer must not block fresh queries");
      assert.equal(current.stats.cacheSaved, false); await assert.rejects(stat(cacheFile), { code: "ENOENT" });
      connection.releaseSnapshot(); await connection.send("flush", {});
      const snapshot = JSON.parse(gunzipSync(await readFile(cacheFile)).toString());
      assert(snapshot.files[0][1].model.strings.includes("latest_generation"));
      assert(!snapshot.files[0][1].model.strings.includes("first_generation"));
    } finally { connection.releaseSnapshot(); await connection.stop(); }
  });

  it("retries budget-omitted files after an indexed file is deleted", async () => {
    const source = ["budget-a", "budget-b"].map(name => ({ path: path.join(temporary, `${name}.c`), uri: pathToFileURL(path.join(temporary, `${name}.c`)).href }));
    for (let i = 0; i < source.length; i++) await writeFile(source[i].path, `int budget_${i};\n`);
    const cacheFile = path.join(temporary, "retry-budget.gz"), connection = client();
    try {
      await connection.send("initialize", { assets, cacheFile, maximumBytes: 1024 * 1024 });
      await connection.send("sync", { key: "large", files: source, maximumBytes: 1024 * 1024, maximumFileSize: 1024 });
      await connection.send("flush", {});
      const saved = JSON.parse(gunzipSync(await readFile(cacheFile)).toString());
      const maximumBytes = Math.max(...saved.files.map(([, entry]: [string, { modelBytes: number }]) => entry.modelBytes));
      const sync = { key: "limited", maximumBytes, maximumFileSize: 1024 };
      const limited = await connection.send("sync", { ...sync, files: source }); assert.equal(limited.stats.files, 1); assert.equal(limited.stats.skipped, 1);
      const freed = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [source[0].uri] });
      assert.equal(freed.stats.files, 1); assert.equal(freed.stats.skipped, 0); assert.equal(freed.stats.checked, 1);
    } finally { await connection.stop(); }
  });
});
