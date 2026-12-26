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
import type { BuiltinIndexStats, SourceRange } from "../../src/builtin/model";
import type { FileProgress } from "../../src/builtin/indexProgress";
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

function client(bundlePath = bundle, workerData?: unknown) {
  const debugSamples: string[] = [];
  const progress: Array<{ progressId: number; files: FileProgress }> = [];
  const worker = new Worker(bundlePath, { workerData }); let id = 0, paused = false;
  let pauseObserver: (() => void) | undefined;
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  worker.on("message", message => {
    if (message.encodingSamples) debugSamples.push(...message.encodingSamples.map((s: {detail: string}) => s.detail));
    if (message.files && message.progressId !== undefined) progress.push(message);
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
  return { send, progress, debugSamples,
    waitForSnapshotPause: () => new Promise<void>((resolve, reject) => {
      if (paused) { resolve(); return; }
      const timer = setTimeout(() => reject(new Error("Snapshot pause timed out")), 15000);
      pauseObserver = () => { clearTimeout(timer); resolve(); };
    }),
    releaseSnapshot: () => worker.postMessage({ releaseSnapshot: true }),
    stop: async () => { await send("flush", {}).catch(() => undefined); return worker.terminate(); },
  };
}

describe("bundled Built-in Index worker and persistent index", () => {
  it("interrupts low-headroom work without losing the committed generation or replacing a good snapshot", async () => {
    const limited = path.join(temporary, "limited.cjs");
    const control = new Int32Array(new SharedArrayBuffer(4));
    await build({ entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, platform: "node", format: "cjs", outfile: limited,
      alias: { "web-tree-sitter": path.resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs") },
      plugins: [{ name: "heap-probe", setup(b) {
        b.onLoad({ filter: /heapProtection\.ts$/ }, async args => ({ loader: "ts",
          contents: 'import { workerData } from "node:worker_threads";\n' + (await readFile(args.path, "utf8"))
            .replace("const reserve =", "if(workerData?.pressure && Atomics.load(workerData.pressure,0)) heap.total_available_size=0; const reserve =") }));
      } }] });
    const file = path.join(temporary, "guard.c"), uri = pathToFileURL(file).href;
    const cacheFile = path.join(temporary, "guard.gz");
    const config = { assets, maximumBytes: 16 * 1024 * 1024, cacheFile, key: "guard" };
    const sync = { ...config, files: [{ uri, path: file }], maximumFileSize: 1024 };
    await writeFile(file, "int old_name;");
    const c = client(limited, { pressure: control });
    const find = (query: string) => c.send("query", { method: "workspace/symbol", params: { query }, documents: [], openUris: [] });
    try {
      await c.send("initialize", config);
      const { stats } = await c.send("sync", sync);
      await c.send("flush", {});
      const bytes = await readFile(cacheFile);
      await writeFile(file, "int replacement;");
      Atomics.store(control, 0, 1);
      await assert.rejects(c.send("sync", { ...sync, mode: "incremental" }), /heap headroom/);
      await assert.rejects(find("old"), /heap headroom/);
      const stopped = (await c.send("stats", {})).stats;
      assert.equal(stopped.protection?.operation, "workspace/symbol");
      assert.equal(stopped.generation, stats.generation);
      Atomics.store(control, 0, 0);
      assert.equal((await find("old")).result.length, 1);
      assert.equal((await c.send("clearProtection", {})).stats.protection, undefined);
      await c.send("sync", sync);
      Atomics.store(control, 0, 1);
      assert.equal((await c.send("flush", {})).stats.protection?.operation, "save");
      assert.deepEqual(await readFile(cacheFile), bytes);
      Atomics.store(control, 0, 0);
      assert.equal((await find("replacement")).result.length, 1);
      await c.send("sync", sync);
      assert.equal((await c.send("flush", {})).stats.cacheSaved, true);
      assert.notDeepEqual(await readFile(cacheFile), bytes);
    } finally { await c.stop(); }
    const committed = await readFile(cacheFile);
    const warm = client(limited, { pressure: control });
    try {
      await warm.send("initialize", { assets, maximumBytes: config.maximumBytes });
      Atomics.store(control, 0, 1);
      await assert.rejects(warm.send("checkCache", config), /heap headroom/);
      const interrupted = (await warm.send("stats", {})).stats;
      assert.equal(interrupted.protection?.kind, "heap");
      assert.equal(interrupted.protection?.operation, "checkCache");
      assert.equal(interrupted.cacheLoaded, false);
      assert.deepEqual(await readFile(cacheFile), committed);
      Atomics.store(control, 0, 0);
      const resumed = await warm.send("checkCache", config);
      assert.equal(resumed.result, true);
      assert.equal(resumed.stats.cacheLoaded, true);
      assert.equal(resumed.stats.protection, undefined);
      const restored = await warm.send("query", {
        method: "workspace/symbol", params: { query: "replacement" }, documents: [], openUris: [],
      });
      assert.equal(restored.result.length, 1);
    } finally { await warm.stop(); }
  });

  it("reparses unchanged files with a new parser and replaces all posting tables on a forced rebuild", async () => {
    const observedBundle = path.join(temporary, "rebuild-worker.cjs");
    await build({ entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, platform: "node", format: "cjs", outfile: observedBundle, logLevel: "silent",
      alias: { "web-tree-sitter": path.resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs") }, plugins: [{ name: "observe-real-parser", setup(builder) {
        builder.onLoad({ filter: /builtin\/parser\.ts$/ }, async args => {
          const original = await readFile(args.path, "utf8");
          const extraction = /return (extractFile\([^;]+\));/;
          assert.match(original, extraction);
          return { loader: "ts", contents: 'import { threadId } from "node:worker_threads";\n' + original.replace(extraction,
            'const file = $1; for (const symbol of file.symbols) symbol.signature += " fixture-parser-" + threadId; return file;') };
        });
        builder.onLoad({ filter: /indexWorker\.ts$/ }, async args => ({ loader: "ts", contents: (await readFile(args.path, "utf8"))
          .replace('import { parentPort }', 'import { parentPort, workerData }')
          .replace("getHeapStatistics()", "(workerData?.fixtureLowHeadroom ? { total_available_size: 0, heap_size_limit: 256 * 1024 * 1024 } : getHeapStatistics())")
          .replace('if (method === "stats") return stats;',
            'if (method === "fixtureGhost") { index.update(parser.parse("file:///fixture-ghost.c", "int ci_fixture_ghost;")); return true; }\nif (method === "stats") return stats;') }));
      } }] });
    const source = path.join(temporary, "force.c"), uri = pathToFileURL(source).href;
    await writeFile(source, "void ci_force_target(void) {}\n");
    const connection = client(observedBundle), sync = { key: "force", files: [{ uri, path: source }], maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    const query = (method: string, params: unknown) => connection.send("query", { method, params, documents: [], openUris: [] });
    const hover = async () => (await query("textDocument/hover", { textDocument: { uri }, position: { line: 0, character: 5 } })).result.contents.value;
    try {
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes }); await connection.send("sync", sync);
      const original = await hover(); assert.match(original, /fixture-parser-/);
      const metadata = await stat(source);
      await connection.send("fixtureGhost", {});
      const update = await connection.send("sync", sync); assert.equal(update.stats.parsed, 0); assert.equal(update.stats.reused, 1);
      assert.equal(await hover(), original); assert.equal((await query("workspace/symbol", { query: "ci_fixture_ghost" })).result.length, 1);
      const forced = await connection.send("sync", { ...sync, rebuild: true });
      assert.equal(forced.stats.updateMode, "rebuild"); assert.equal(forced.stats.parsed, 1); assert.equal(forced.stats.reused, 0);
      assert.notEqual(await hover(), original, "A real parse in a fresh worker must produce a new parser ticket");
      assert.equal((await query("workspace/symbol", { query: "ci_fixture_ghost" })).result.length, 0, "A forced rebuild must replace, not merely patch, the query tables");
      assert.equal((await stat(source)).mtimeMs, metadata.mtimeMs, "Rebuilding must not edit source files");
      const after = await connection.send("sync", { ...sync, mode: "incremental" }); assert.equal(after.stats.parsed, 0); assert.equal(after.stats.reused, 1);
      const empty = await connection.send("sync", { ...sync, files: [], rebuild: true }); assert.equal(empty.stats.files, 0); assert(empty.stats.generation! > forced.stats.generation!);
    } finally { await connection.stop(); }
    const lowMemory = client(observedBundle, { fixtureLowHeadroom: true }), cacheFile = path.join(temporary, "low-headroom.gz");
    try {
      await lowMemory.send("initialize", { assets, maximumBytes: sync.maximumBytes, cacheFile }); await lowMemory.send("sync", sync); await lowMemory.send("flush", {});
      const saved = await readFile(cacheFile);
      await assert.rejects(lowMemory.send("sync", { ...sync, rebuild: true }), /heap headroom/);
      const retained = await lowMemory.send("query", { method: "workspace/symbol", params: { query: "ci_force_target" }, documents: [], openUris: [] });
      assert.equal(retained.result.length, 1); assert(retained.stats.available); assert(retained.stats.updateError);
      assert.deepEqual(await readFile(cacheFile), saved, "Low-memory rejection must retain the previous snapshot");
      assert.equal((await lowMemory.send("sync", sync)).stats.reused, 1);
    } finally { await lowMemory.stop(); }
  });

  it("restores a completion tree after eviction without changing the disk index", async () => {
    const source = path.join(temporary, "complete.c"), uri = pathToFileURL(source).href, connection = client();
    const text = "int active_name; int f(){ return act; }";
    const sync = { key: "complete", files: [{ uri, path: source }], maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    const query = (includeText: boolean) => connection.send("query", { method: "textDocument/completion",
      params: { textDocument: { uri }, offset: text.lastIndexOf("act") + 3 }, openUris: [uri], maximumFileSize: 1024,
      documents: includeText ? [{ uri, text, dirty: false }] : [] });
    try {
      await writeFile(source, text);
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes });
      const initial = await connection.send("sync", sync);
      const first = await query(true);
      assert.equal(first.result.items[0].name, "active_name");
      assert.deepEqual((await query(false)).result, first.result);
      for (let i = 0; i < 9; ++i) await connection.send("documentOutline", { uri: uri + i, text: "int other;" });
      assert.equal((await query(false)).result.needsDocument, true);
      const restored = await query(true);
      assert.deepEqual(restored.result, first.result);
      assert.equal(restored.stats.generation, initial.stats.generation);
    } finally { await connection.stop(); }
  });

  it("retires clean editor overlays when the saved disk model changes", async () => {
    const source = path.join(temporary, "clean-overlay.c"), uri = pathToFileURL(source).href, connection = client();
    const sync = { key: "clean-overlay", files: [{ uri, path: source }], maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    const query = (word: string, documents: any[] = []) => connection.send("query", { method: "workspace/symbol", params: { query: word }, documents, openUris: [uri], maximumFileSize: 1024 });
    try {
      await writeFile(source, "int disk_before;\n");
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes }); await connection.send("sync", sync);
      assert.equal((await query("editor_before", [{ uri, text: "int editor_before;\n", dirty: false }])).result.length, 1);
      await writeFile(source, "int disk_after;\n"); await connection.send("sync", { ...sync, mode: "incremental" });
      assert.equal((await query("disk_after")).result.length, 1);
      assert.equal((await query("editor_before")).result.length, 0);
    } finally { await connection.stop(); }
  });

  it("publishes a coherent generation for a large replacement instead of partial file tables", async () => {
    const files = [];
    for (let i = 0; i < 60; i++) {
      const source = path.join(temporary, `staged-${i}.c`); await writeFile(source, `int staged_old_${i};\n`);
      files.push({ uri: pathToFileURL(source).href, path: source });
    }
    const connection = client(), sync = { key: "staged", files, maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    try {
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes }); await connection.send("sync", sync);
      for (let i = 0; i < files.length; i++) await writeFile(files[i].path, `int staged_new_${i};\n`);
      let finished = false, samples = 0;
      const updating = connection.send("sync", sync).finally(() => { finished = true; });
      while (!finished) {
        const result = await connection.send("query", { method: "workspace/symbol", params: { query: "staged_" }, documents: [], openUris: [] });
        assert.equal(result.result.length, 60);
        const old = result.result.filter((symbol: any) => symbol.name.includes("_old_")).length;
        assert(old === 0 || old === 60, "A query must not see partially replaced posting tables"); samples++;
      }
      await updating; assert(samples > 0);
    } finally { await connection.stop(); }
  });

  it("serves committed queries while the CPU builder is paused, preserves overlays, and retains the index on failure", async () => {
    const pausedBundle = path.join(temporary, "nonblocking-worker.cjs"), gate = new SharedArrayBuffer(8), flags = new Int32Array(gate);
    Atomics.store(flags, 0, 1);
    await build({ entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, platform: "node", format: "cjs", outfile: pausedBundle, logLevel: "silent",
      alias: { "web-tree-sitter": path.resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs") }, plugins: [{ name: "pause-source-builder", setup(builder) {
        builder.onLoad({ filter: /source(?:Builder|ParserClient)\.ts$/ }, async args => {
          let source = await readFile(args.path, "utf8");
          source = source.replace("cInsightSourceBuilder: true", "cInsightSourceBuilder: true, fixtureGate: require('node:worker_threads').workerData?.fixtureGate");
          source = source.replace("const { file, previous } = params;", 'const gate = workerData?.fixtureGate && new Int32Array(workerData.fixtureGate);\nif (gate) { if (Atomics.load(gate, 0) === -1) throw new Error("injected source build failure"); if (Atomics.load(gate, 0) === 0) { Atomics.store(gate, 1, 1); Atomics.wait(gate, 0, 0); } }\nconst { file, previous } = params;');
          return { contents: source, loader: "ts" };
        });
      } }] });
    const source = path.join(temporary, "nonblocking.c"), uri = pathToFileURL(source).href, cacheFile = path.join(temporary, "nonblocking.gz");
    const connection = client(pausedBundle, { fixtureGate: gate });
    const sync = { key: "nonblocking", files: [{ uri, path: source }], maximumBytes: 1024 * 1024, maximumFileSize: 1024 };
    const query = (word: string, documents: any[] = [], openUris: string[] = []) => connection.send("query", { method: "workspace/symbol", params: { query: word }, documents, openUris, maximumFileSize: 1024 });
    let updating: Promise<unknown> | undefined;
    const release = () => { Atomics.store(flags, 0, 1); Atomics.notify(flags, 0); };
    try {
      await writeFile(source, "void previous_symbol(void) {}\n");
      await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes });
      const cold = await connection.send("sync", sync); await connection.send("flush", {});
      const roots = (await connection.send("query", { method: "textDocument/prepareCallHierarchy", params: { textDocument: { uri }, position: { line: 0, character: 5 } }, documents: [], openUris: [] })).result;
      await writeFile(source, "void current_symbol(void) {}\n");
      Atomics.store(flags, 0, 0);
      updating = connection.send("sync", { ...sync, mode: "incremental" });
      const deadline = Date.now() + 5000;
      while (!Atomics.load(flags, 1) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(Atomics.load(flags, 1), 1, "The builder must actually be CPU-blocked");
      const before = await Promise.race([query("previous_symbol"), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Query waited for paused CPU builder")), 1500))]);
      assert.equal(before.result.length, 1); assert(before.stats.available); assert(before.stats.updating);
      assert.equal((await query("current_symbol")).result.length, 0);
      assert.equal((await query("unsaved_symbol", [{ uri, text: "int unsaved_symbol;\n", dirty: true }], [uri])).result.length, 1);
      assert.equal(JSON.parse(gunzipSync(await readFile(cacheFile)).toString()).files[0][1].model.strings.includes("previous_symbol"), true);
      release(); await updating;
      assert.equal((await query("unsaved_symbol", [], [uri])).result.length, 1, "Commit must retain the newest dirty overlay");
      const committed = await query("current_symbol"); assert.equal(committed.result.length, 1); assert(committed.stats.generation! > cold.stats.generation!);
      await assert.rejects(connection.send("query", { method: "callHierarchy/incomingCalls", params: { item: roots[0] }, documents: [], openUris: [] }), /stale/);
      Atomics.store(flags, 0, -1); await writeFile(source, "void failed_symbol(void) {}\n");
      await assert.rejects(connection.send("sync", { ...sync, mode: "incremental" }), /injected source build failure/);
      const retained = await query("current_symbol"); assert.equal(retained.result.length, 1); assert(retained.stats.available); assert(retained.stats.updateError);
      release(); await connection.send("sync", { ...sync, mode: "incremental" });
      assert.equal((await query("failed_symbol")).result.length, 1);
      Atomics.store(flags, 1, 0); Atomics.store(flags, 0, 0);
      updating = connection.send("sync", { ...sync, rebuild: true });
      const rebuildDeadline = Date.now() + 5000;
      while (!Atomics.load(flags, 1) && Date.now() < rebuildDeadline) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(Atomics.load(flags, 1), 1);
      assert.equal((await query("failed_symbol")).result.length, 1, "A paused forced rebuild must retain the committed query index");
      await query("during_rebuild", [{ uri, text: "int during_rebuild;\n", dirty: true }], [uri]);
      release(); const rebuilt = await updating; assert.equal((rebuilt as any).stats.updateMode, "rebuild");
      assert.equal((await query("during_rebuild", [], [uri])).result.length, 1);
      assert.equal((await query("failed_symbol")).result.length, 1);
      Atomics.store(flags, 0, -1);
      await assert.rejects(connection.send("sync", { ...sync, rebuild: true }), /injected source build failure/);
      assert.equal((await query("failed_symbol")).result.length, 1, "A failed forced rebuild must not destroy the previous index");
      release();
      Atomics.store(flags, 1, 0); Atomics.store(flags, 0, 0);
      await writeFile(source, "void obsolete_scope(void) {}\n");
      updating = connection.send("sync", { ...sync, mode: "incremental" });
      const obsolete = assert.rejects(updating, /superseded/);
      const scopeDeadline = Date.now() + 5000;
      while (!Atomics.load(flags, 1) && Date.now() < scopeDeadline) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(Atomics.load(flags, 1), 1);
      await connection.send("invalidate", { blockQueries: true }); await obsolete;
      await assert.rejects(query("failed_symbol"), /not ready/);
      release(); await connection.send("sync", { ...sync, key: "new-scope" });
      assert.equal((await query("obsolete_scope")).result.length, 1);
    } finally { release(); await updating?.catch(() => undefined); await connection.stop(); }
  });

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
        assert.equal(connection.debugSamples.length, 0);
        const wrong = await connection.send("sync", { ...sync, files, debug:true });
        assert.deepEqual(connection.debugSamples, ["skip=encoding", "skip=encoding"]);
        assert.equal(wrong.stats.files, 0); assert.equal(wrong.stats.skipped, 2);
        assert.deepEqual(wrong.stats.skipReasons, { encoding: 2 }); assert.deepEqual(wrong.stats.encodings, {});
        const detected = await connection.send("sync", { ...sync, files: files.map(file => ({ ...file, encodingPolicy: { ...options, encoding: "utf8", autoGuessEncoding: true, candidateGuessEncodings: ["utf8", "gbk"] } })) });
        assert.equal(detected.stats.files, 2); assert.equal(detected.stats.skipped, 0);
        assert.equal(detected.stats.guessedFiles, 2);
        assert.equal((await query(connection, "textDocument/references", params)).result.length, 1);
      } finally { await connection.stop(); }
    }
  });

  it("CI-REG-064: repairs sparse and ambiguous GBK files incrementally and keys warm snapshots by the rules", async () => {
    const cacheFile = path.join(temporary, "sparse.gz");
    const files = await Promise.all(["中文", "注", "ascii"].map(async (comment, n) => {
      const file = path.join(temporary, "short" + n + ".h");
      await writeFile(file, iconv.encode("/* " + comment + " */ int sparse" + n + ";\n", "gbk"));
      return { path: file, uri: pathToFileURL(file).href, encodingPolicy: { encoding: "utf8",
        autoGuessEncoding: true, candidateGuessEncodings: ["utf8", "gb2312"], gb18030Fallback: true } };
    }));
    const sync = { key: "sparse", cacheFile, maximumBytes: 1024 * 1024, maximumFileSize: 1024 * 1024 };
    const forced = files.slice(0, 2).map(file => ({ ...file, encodingPolicy: { ...file.encodingPolicy, override: "gbk" } }));
    const connection = client();
    try {
      await connection.send("initialize", { assets, ...sync });
      const automatic = (await connection.send("sync", { ...sync, files })).stats;
      assert.equal(automatic.gb18030Files, 1);
      assert.deepEqual(automatic.encodings, { gb18030: 1, utf8: 2 });
      const manual = (await connection.send("sync", { ...sync, files: forced, mode: "incremental", snapshotKey: "manual" })).stats;
      assert.equal(manual.checked, 2); assert.equal(manual.parsed, 1);
      assert.equal(manual.manualEncodingFiles, 2); assert.equal(manual.gb18030Files, 0);
      assert.deepEqual(manual.encodings, { gbk: 2, utf8: 1 });
      const result = await connection.send("query", { method: "workspace/symbol", params: { query: "sparse1" }, openUris: [] });
      assert.equal(result.result[0].location.range.cInsightSource.encoding, "gbk");
    } finally { await connection.stop(); }
    for (const snapshotKey of ["manual", "new-rules"]) {
      const warm = client();
      try {
        const { stats } = await warm.send("initialize", { assets, ...sync, snapshotKey });
        assert.equal(stats.available, snapshotKey === "manual");
        if (!stats.available) continue;
        assert.equal(stats.manualEncodingFiles, 2);
        const restore = await warm.send("sync", { ...sync, mode: "incremental", files: [files[1]], snapshotKey: "single" });
        assert.equal(restore.stats.manualEncodingFiles, 1);
        assert.equal(restore.stats.checked, 1);
      } finally { await warm.stop(); }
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

  it("CI-REG-065: restores a full model budget plus more than 1 MiB of metadata twice", async () => {
    const source = path.join(temporary, "capacity.c"), cacheFile = path.join(temporary, "capacity.gz");
    await writeFile(source, "int x;\n");
    const files = Array.from({ length: 3200 }, (_, i) => ({
      uri: "file:///fixture/" + "a".repeat(120) + String(i).padStart(4, "0") + ".c", path: source,
    }));
    const sync = { key: "capacity", maximumBytes: 16 * 1024 * 1024, maximumFileSize: 1024, files };
    const cold = client();
    try {
      await cold.send("initialize", { assets, ...sync, cacheFile });
      const first = await cold.send("sync", sync);
      assert.equal(first.stats.parsed, files.length);
      sync.maximumBytes = first.stats.modelBytes!;
      assert((await cold.send("flush", {})).stats.cacheSaved);
    } finally { await cold.stop(); }
    const snapshot = await readFile(cacheFile);
    assert(gunzipSync(snapshot).length > sync.maximumBytes + 1024 * 1024);
    for (let pass = 0; pass < 2; pass++) {
      const warm = client();
      try {
        assert((await warm.send("initialize", { assets, ...sync, cacheFile })).stats.cacheLoaded);
        const { stats } = await warm.send("sync", sync);
        assert.deepEqual([stats.checked, stats.parsed, stats.reused], [files.length, 0, files.length]);
        await warm.send("flush", {});
        assert.deepEqual(await readFile(cacheFile), snapshot);
      } finally { await warm.stop(); }
    }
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
    connection = client();
    try {
      const incompatible = await connection.send("initialize", { assets, cacheFile, maximumBytes: sync.maximumBytes, key: "changed-encoding-or-exclusion" });
      assert.equal(incompatible.stats.available, false, "An incompatible warm snapshot must not become queryable");
      assert.equal((await connection.send("checkCache", {cacheFile, key: "changed-encoding-or-exclusion"})).result, false);
      await assert.rejects(connection.send("query", query("disk_value")), /not ready/);
    } finally { await connection.stop(); }
    await utimes(cacheFile, new Date(1000000000), new Date(1000000000));
    connection = client();
    try {
      await connection.send("initialize", { assets, maximumBytes: sync.maximumBytes });
      const initialized = await connection.send("checkCache", { cacheFile, key: sync.key });
      assert.equal(initialized.result, true);
      assert.equal(initialized.stats.cacheLoaded, true);
      assert.equal((await connection.send("query", query("disk_value"))).result.length, 1, "A compatible warm snapshot must serve queries before reconciliation");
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

  it("switches project cache targets without migrating old snapshots and retains memory queries when persistence fails", async () => {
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
      const rebuilt = await connection.send("sync", { ...sync, ...location });
      assert.equal(rebuilt.stats.parsed, 1); assert.equal(rebuilt.stats.reused, 0);
      assert.equal((await connection.send("flush", {})).stats.cacheSaved, true);
      assert.equal(rebuilt.stats.cacheFile, location.cacheFile); assert(await stat(old));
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
    const tokens = async (): Promise<Uint32Array> => (await connection.send("query", {
      method: "textDocument/semanticTokens", params: { textDocument: { uri: files[50].uri } }, documents: [], openUris: [],
    })).result;
    const uses = async (): Promise<string[]> => (await connection.send("query", {
      method: "textDocument/references", params: { textDocument: { uri: files[0].uri }, position: { line: 0, character: 4 },
        context: { includeDeclaration: false } }, documents: [], openUris: [],
    })).result.map(({ uri, range }: { uri: string; range: SourceRange }) => `${uri}:${range.start.line}:${range.start.character}`).sort();
    let savedTokens: Uint32Array, savedUses: string[];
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
      assert.equal((await uses()).length, 101);
      await rm(files[20].path);
      const deleted = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [files[20].uri] });
      assert.equal(deleted.stats.checked, 0); assert.equal(deleted.stats.files, 99);
      assert.equal((await connection.send("query", query("use_20"))).result.length, 0);
      const movedPath = path.join(root, "moved.c"), moved = { uri: pathToFileURL(movedPath).href, path: movedPath };
      await rename(files[30].path, moved.path);
      const renamed = await connection.send("sync", { ...sync, mode: "incremental", files: [moved], deleted: [files[30].uri] });
      assert.equal(renamed.stats.checked, 1); assert.equal(renamed.stats.files, 99);
      assert.equal((await connection.send("query", query("use_30"))).result[0].location.uri, moved.uri);
      savedUses = await uses();
      savedTokens = await tokens();
      assert.equal(savedUses.length, 100);
      assert.equal(savedTokens.length, 3 * 5);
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
      const current = { ...sync, files: [...files.filter((_, i) => i !== 20 && i !== 30), moved] };
      const warm = await connection.send("sync", current);
      assert.equal(warm.stats.parsed, 0); assert.equal(warm.stats.reused, 99);
      assert.equal((await connection.send("query", query("unsaved_symbol"))).result.length, 0);
      assert.equal((await connection.send("query", query("renamed_50"))).result.length, 1);
      assert.deepEqual(await tokens(), savedTokens);
      assert.deepEqual(await uses(), savedUses);
      const rebuilt = await connection.send("sync", { ...current, rebuild: true });
      assert.equal(rebuilt.stats.parsed, 99);
      assert.deepEqual(await tokens(), savedTokens);
      assert.deepEqual(await uses(), savedUses);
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

  it("bounds a file exception on disk and in overlays without bypassing the model budget", async () => {
    const source = path.join(temporary, "approved.c"), uri = pathToFileURL(source).href, connection = client();
    const text = "int approved_name;", file = { uri, path: source, approvedBytes: text.length };
    await writeFile(source, text);
    const sync = { maximumFileSize: 5, maximumBytes: 1024 * 1024, files: [file], key: "allowed" };
    try {
      await connection.send("initialize", { assets, ...sync });
      const limited = await connection.send("sync", { ...sync, maximumBytes: 3, key: "low" });
      assert.equal(limited.stats.skipReasons?.budget, 1);
      assert.equal((await connection.send("sync", sync)).stats.files, 1);
      const query = (text: string) => connection.send("query", { maximumFileSize: 5, documents: [{ ...file, text }],
        method: "workspace/symbol", params: { query: "edited" }, openUris: [uri] });
      assert.equal((await query("int edited;")).result.length, 1);
      await assert.rejects(query(text + " "), /maximumFileSize/);
      await writeFile(source, text + " ");
      const grown = await connection.send("sync", { ...sync, mode: "incremental" });
      assert.equal(grown.stats.skipReasons?.size, 1);
      const revoked = await connection.send("sync", { ...sync, key: "revoked", files: [{ uri, path: source }] });
      assert.equal(revoked.stats.files, 0);
    } finally { await connection.stop(); }
  });

  it("pages committed skips separately from query stats even when only skipped files change", async () => {
    const source = path.join(temporary, "large.c"), connection = client();
    await writeFile(source, "int large;");
    const files = Array.from({ length: 1001 }, (_, i) => ({ path: source, uri: pathToFileURL(path.join(temporary, String(1000 - i).padStart(4, "0") + ".c")).href }));
    const sync = { key: "page", maximumBytes: 1024, maximumFileSize: 2 };
    try {
      await connection.send("initialize", { assets, ...sync });
      const { stats } = await connection.send("sync", { ...sync, files });
      assert.equal(stats.skipped, files.length);
      assert.ok(!JSON.stringify(stats).includes(files[0].uri));
      const page = { revision: stats.skipRevision, reason: "size", offset: 0 };
      const first = await connection.send("skipPage", page);
      assert.equal(first.stats, undefined);
      assert.equal(first.result.length, 100);
      assert.equal(first.result[0].uri, files[1000].uri);
      assert.equal(first.result[0].size, 10);
      assert.equal((await connection.send("skipPage", { ...page, offset: 1000 })).result.length, 1);
      const next = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [files[0].uri] });
      assert.equal(next.stats.generation, stats.generation);
      assert.equal(next.stats.skipped, 1000);
      assert.deepEqual((await connection.send("skipPage", page)).result, []);
      await connection.send("setIgnored", { rules: [{ uri: files[1].uri, reason: "size" }] });
      const states = await connection.send("fileCoverage", { uris: [files[1].uri, files[0].uri, files[999].uri] });
      assert.equal(states.stats, undefined);
      assert.deepEqual(states.result, [{ reason: "size", size: 10, ignored: true }, "missing", { reason: "size", size: 10, ignored: false }]);
    } finally { await connection.stop(); }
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
      const limited = await connection.send("sync", { ...sync, files: source, progressId: 5 }); assert.equal(limited.stats.files, 1); assert.equal(limited.stats.skipped, 1);
      assert.equal(limited.stats.maximumBytes, maximumBytes);
      assert.equal(limited.stats.modelBytes, saved.files[0][1].modelBytes);
      assert.equal(limited.stats.budgetSkippedBytes, saved.files[1][1].modelBytes);
      const page = await connection.send("skipPage", { revision: limited.stats.skipRevision, reason: "budget", offset: 0 });
      assert.equal(page.result[0].modelBytes, limited.stats.budgetSkippedBytes);
      const muted = await connection.send("setIgnored", { rules: [{ uri: source[1].uri, reason: "budget" }] });
      assert.deepEqual(muted.stats.ignoredReasons, { budget: 1 });
      assert.equal(muted.stats.generation, limited.stats.generation);
      assert.equal(muted.stats.budgetSkippedBytes, limited.stats.budgetSkippedBytes);
      const ignored = await connection.send("skipPage", { revision: muted.stats.skipRevision, reason: "ignored", offset: 0 });
      assert.equal(ignored.result[0].uri, source[1].uri);
      assert.deepEqual(connection.progress.find(event => event.progressId === 5)?.files.budget, { modelBytes: 0, maximumBytes });
      assert.deepEqual(connection.progress.at(-1), { progressId: 5, files: {
        phase: "organizing", total: 2, completed: 2, parsed: 0, reused: 1, skipped: 1,
        budget: { modelBytes: limited.stats.modelBytes, maximumBytes },
      } });
      const freed = await connection.send("sync", { ...sync, mode: "incremental", files: [], deleted: [source[0].uri], progressId: 6 });
      assert.deepEqual([...new Set(connection.progress.filter(event => event.progressId === 6).map(event => event.files.phase))], ["retrying", "organizing"]);
      assert.equal(connection.progress.at(-1)?.files.total, undefined);
      assert.equal(connection.progress.at(-1)?.files.completed, 1);
      assert.deepEqual(connection.progress.find(event => event.progressId === 6)?.files.budget, { modelBytes: 0, maximumBytes });
      assert.deepEqual(connection.progress.at(-1)?.files.budget, { modelBytes: freed.stats.modelBytes, maximumBytes });
      assert.equal(freed.stats.files, 1); assert.equal(freed.stats.skipped, 0); assert.equal(freed.stats.checked, 1);
      assert.equal(freed.stats.budgetSkippedBytes, 0);
      assert.deepEqual((await connection.send("fileCoverage", { uris: source.map(file => file.uri) })).result, ["missing", "indexed"]);
      assert.deepEqual(freed.stats.ignoredReasons, {});
      const resized = await connection.send("sync", { ...sync, maximumFileSize: 1, files: [source[1]] });
      assert.deepEqual(resized.stats.skipReasons, { size: 1 });
      assert.deepEqual(resized.stats.ignoredReasons, {});
    } finally { await connection.stop(); }
  });
});
