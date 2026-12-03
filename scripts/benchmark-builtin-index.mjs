import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const root = process.argv[2];
if (!root) throw new Error("Usage: node scripts/benchmark-builtin-index.mjs SOURCE_ROOT [MAXIMUM_INDEX_MIB=256]");
const maximumBytes = Number(process.argv[3] ?? 256) * 1024 * 1024;
const temporary = await mkdtemp(join(tmpdir(), "c-insight-builtin-benchmark-"));
const paths = [];
async function discover(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if ([".git", "node_modules"].includes(entry.name)) continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) await discover(file);
    else if (entry.isFile() && /\.(?:c|h|cc|cpp|cxx|hpp|hh|hxx|inl|inc)$/i.test(entry.name)) paths.push(file);
  }
}
function connection() {
  const worker = new Worker(resolve("dist/builtinIndexWorker.js"), { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
  let next = 0;
  const pending = new Map();
  worker.on("message", message => {
    if (!message.id) return;
    const observer = pending.get(message.id); pending.delete(message.id);
    if (message.error) observer?.reject(new Error(message.error)); else observer?.resolve(message);
  });
  worker.on("error", error => { for (const observer of pending.values()) observer.reject(error); pending.clear(); });
  return { worker, send: (method, params) => new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, { resolve, reject }); worker.postMessage({ id, method, params });
  }) };
}
let active, monitor;
try {
  await discover(resolve(root)); paths.sort();
  const files = paths.map(path => ({ path, uri: pathToFileURL(path).href }));
  const cacheFile = join(temporary, "index.gz");
  for (const pass of ["cold", "warm"]) {
    active = connection(); const started = performance.now();
    let peakRss = process.memoryUsage().rss, finished = false, queriesWhileUpdating = 0;
    const queryLatencies = [];
    monitor = setInterval(() => {peakRss = Math.max(peakRss, process.memoryUsage().rss);}, 10);
    await active.send("initialize", { assets: resolve("dist/tree-sitter"), cacheFile, maximumBytes });
    const syncing = active.send("sync", { key: "read-only-benchmark", files, maximumBytes, maximumFileSize: 2 * 1024 * 1024 }).finally(() => {finished = true;});
    while (pass === "warm" && !finished) {
      const queryStart = performance.now();
      const result = await active.send("query", {method: "workspace/symbol", params: {query: "main"}, documents: [], openUris: [], maximumFileSize: 2 * 1024 * 1024});
      queryLatencies.push(performance.now() - queryStart);
      if (result.stats.updating) queriesWhileUpdating++;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const { stats } = await syncing;
    const indexMs = Math.round(performance.now() - started);
    const queryStarted = performance.now();
    const result = await active.send("query", { method: "workspace/symbol", params: { query: "main" }, documents: [], openUris: [], maximumFileSize: 2 * 1024 * 1024 });
    const symbolQueryMs = Math.round(performance.now() - queryStarted), checkpointStarted = performance.now();
    const saved = await active.send("flush", {});
    console.log(JSON.stringify({ pass, inputFiles: files.length, maximumIndexMiB: maximumBytes / 1024 / 1024, indexMs, stats: {...stats, ...saved.stats},
      symbolQueryMs, checkpointWaitMs: Math.round(performance.now() - checkpointStarted), matches: result.result.length,
      cacheBytes: (await stat(cacheFile)).size, processRssMiB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      processPeakRssMiB: Math.round(peakRss / 1024 / 1024), queriesWhileUpdating, maximumConcurrentQueryMs: queryLatencies.length ? Math.round(Math.max(...queryLatencies)) : undefined }));
    clearInterval(monitor);
    await active.worker.terminate(); active = undefined;
  }
} finally {
  clearInterval(monitor);
  if (active) await active.worker.terminate(); await rm(temporary, { recursive: true, force: true });
}
