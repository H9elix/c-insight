import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";

const {values} = parseArgs({options: {baseline: {type: "string"}, files: {type: "string", default: "1000"}}});
const count = Number(values.files);
assert(Number.isInteger(count) && count >= 1 && count <= 10000);
if (values.baseline) assert(/^[a-f0-9]{7,40}$/.test(values.baseline), "Use a commit hash for --baseline");
const temporary = await mkdtemp(join(tmpdir(), "c-insight-incremental-benchmark-"));
let active;
try {
  const files = Array.from({length: count}, (_, file) => ({path: join(temporary, `source${file}.c`), uri: pathToFileURL(join(temporary, `source${file}.c`)).href}));
  const source = file => Array.from({length: 8}, (_, fn) => `int f_${file}_${fn}(int value) { int local = value + ${fn}; for (int i=0; i<4; i++) local += i; return local; }`).join("\n") + "\n";
  for (const baseline of values.baseline ? [true, false] : [false]) {
    for (let i = 0; i < files.length; i++) await writeFile(files[i].path, source(i));
    let worker, baselineIncremental = false;
    if (baseline) {
      const result = await build({entryPoints: ["src/builtin/indexWorker.ts"], bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
        alias: {"web-tree-sitter": resolve("node_modules/web-tree-sitter/web-tree-sitter.cjs")}, plugins: [{name: "baseline-source", setup(builder) {
          builder.onLoad({filter: /[\\/]src[\\/]builtin[\\/].*\.ts$/}, args => {
            const contents = execFileSync("git", ["show", `${values.baseline}:${relative(process.cwd(), args.path).replaceAll("\\", "/")}`], {encoding: "utf8"});
            if (args.path.endsWith("indexWorker.ts")) baselineIncremental = contents.includes('params.mode !== "incremental"');
            return {loader: "ts", contents};
          });
        }}]});
      const baselineBundle = join(temporary, "baseline-worker.cjs");
      await writeFile(baselineBundle, result.outputFiles[0].text);
      worker = new Worker(baselineBundle);
    } else worker = new Worker(resolve("dist/builtinIndexWorker.js"));
    active = worker;
    let serial = 0; const pending = new Map();
    worker.on("message", message => {
      if (!message.id) return;
      const observer = pending.get(message.id); pending.delete(message.id);
      if (message.error) observer?.reject(new Error(message.error)); else observer?.resolve(message);
    });
    worker.on("error", error => {for (const observer of pending.values()) observer.reject(error); pending.clear();});
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++serial, timer = setTimeout(() => {pending.delete(id); reject(new Error(`Timed out: ${method}`));}, 45000);
      pending.set(id, {resolve: value => {clearTimeout(timer); resolve(value);}, reject: error => {clearTimeout(timer); reject(error);}});
      worker.postMessage({id, method, params});
    });
    const cacheFile = join(temporary, baseline ? "baseline.gz" : "incremental.gz");
    const sync = {key: "synthetic-save-probe", maximumBytes: 256 * 1024 * 1024, maximumFileSize: 2 * 1024 * 1024};
    await send("initialize", {assets: resolve("dist/tree-sitter"), cacheFile, maximumBytes: sync.maximumBytes});
    for (const pass of ["cold", "single-file-save", "single-file-save-again"]) {
      if (pass !== "cold") await writeFile(files[0].path, (await readFile(files[0].path, "utf8")) + `/* ${pass} */\n`);
      const started = performance.now();
      const full = pass === "cold" || baseline && !baselineIncremental;
      const {stats} = await send("sync", {...sync, files: full ? files : [files[0]], mode: full ? "full" : "incremental"});
      const foregroundMs = performance.now() - started, queryStarted = performance.now();
      const queried = await send("query", {method: "workspace/symbol", params: {query: "f_0_0"}, documents: [], openUris: [], maximumFileSize: sync.maximumFileSize});
      assert.equal(stats.files, count); assert.equal(stats.skipped, 0); assert.equal(queried.result.length, 1);
      if (!baseline && pass !== "cold") {assert.equal(stats.checked, 1); assert.equal(stats.parsed, 1); assert.equal(stats.reused, count - 1);}
      console.log(JSON.stringify({engine: baseline ? values.baseline : "working-tree", pass, files: stats.files, symbols: stats.symbols, occurrences: stats.occurrences,
        checked: stats.checked, parsed: stats.parsed, reused: stats.reused, foregroundMs: Math.round(foregroundMs), queryMs: Math.round(performance.now() - queryStarted), persistence: stats.persistence}));
    }
    // Rebuild many changed models while an unrelated browsing query remains active.
    if (count > 1) {
      for (let i = 0; i < files.length; i++) await writeFile(files[i].path, (await readFile(files[i].path, "utf8")) + "/* bulk-save */\n");
      let finished = false, peakRss = process.memoryUsage().rss, oldGenerationQueries = 0;
      const latencies = [], monitor = setInterval(() => {peakRss = Math.max(peakRss, process.memoryUsage().rss);}, 10);
      const start = performance.now();
      const updating = send("sync", {...sync, files, mode: baseline && !baselineIncremental ? "full" : "incremental"}).finally(() => {finished = true;});
      try {
        while (!finished) {
          const queryStart = performance.now();
          const queried = await send("query", {method: "workspace/symbol", params: {query: "f_0_0"}, documents: [], openUris: [], maximumFileSize: sync.maximumFileSize});
          assert.equal(queried.result.length, 1); latencies.push(performance.now() - queryStart);
          if (queried.stats.updating) oldGenerationQueries++;
          await new Promise(resolve => setTimeout(resolve, 2));
        }
        const {stats} = await updating;
        assert.equal(stats.files, count); assert.equal(stats.skipped, 0);
        latencies.sort((a, b) => a - b);
        console.log(JSON.stringify({engine: baseline ? values.baseline : "working-tree", pass: "bulk-save-with-queries", files: stats.files,
          updateMs: Math.round(performance.now() - start), queries: latencies.length, oldGenerationQueries,
          p95QueryMs: Math.round(latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * .95))]), maximumQueryMs: Math.round(latencies.at(-1)),
          processPeakRssMiB: Math.round(peakRss / 1024 / 1024)}));
      } finally {clearInterval(monitor); await updating;}
    }
    if (!baseline || baselineIncremental) await send("flush", {});
    const saved = JSON.parse(gunzipSync(await readFile(cacheFile)).toString());
    assert.equal(saved.files.length, count);
    assert.equal(saved.files.find(([uri]) => uri === files[0].uri)[1].model.hash, createHash("sha256").update(await readFile(files[0].path)).digest("hex"));
    await worker.terminate(); active = undefined;
  }
} finally {if (active) await active.terminate(); await rm(temporary, {recursive: true, force: true});}
