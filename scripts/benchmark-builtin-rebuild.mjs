import assert from "node:assert/strict";
import {readdir} from "node:fs/promises";
import {resolve, join} from "node:path";
import {pathToFileURL} from "node:url";
import {Worker} from "node:worker_threads";
import {queryHeapLimitMiB} from "../dist/src/builtin/resourceLimits.js";

if (!process.argv[2]) throw new Error("Usage: node scripts/benchmark-builtin-rebuild.mjs SOURCE_ROOT [MAXIMUM_INDEX_MIB=256]");
const modelMiB = Number(process.argv[3] ?? 256);
assert(Number.isFinite(modelMiB) && modelMiB > 0);
const files = [];
async function discover(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if ([".git", "node_modules", ".c-insight"].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await discover(path);
    else if (entry.isFile() && /\.(?:c|h|cc|cpp|cxx|hpp|hh|hxx|inl|inc)$/i.test(entry.name)) files.push({path, uri: pathToFileURL(path).href});
  }
}
await discover(resolve(process.argv[2])); files.sort((a, b) => a.path.localeCompare(b.path));
const worker = new Worker(resolve("dist/builtinIndexWorker.js"), {resourceLimits: {maxOldGenerationSizeMb: queryHeapLimitMiB(modelMiB)}});
let id = 0;
const pending = new Map();
worker.on("message", message => {
  if (!message.id) return;
  const observer = pending.get(message.id); pending.delete(message.id);
  if (message.error) observer.reject(new Error(message.error)); else observer.resolve(message);
});
worker.on("error", error => { for (const observer of pending.values()) observer.reject(error); pending.clear(); });
const send = (method, params) => new Promise((resolve, reject) => { pending.set(++id, {resolve, reject}); worker.postMessage({id, method, params}); });
let peak = 0;
const monitor = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
try {
  const sync = {key: "read-only-rebuild-check", maximumBytes: modelMiB * 1024 * 1024, maximumFileSize: 2 * 1024 * 1024, files};
  await send("initialize", {assets: resolve("dist/tree-sitter"), maximumBytes: sync.maximumBytes});
  let started = performance.now();
  const cold = await send("sync", sync);
  console.log(JSON.stringify({phase: "cold", ms: Math.round(performance.now() - started), files: cold.stats.files, symbols: cold.stats.symbols, skipped: cold.stats.skipped}));
  started = performance.now(); let finished = false, queries = 0, maxQuery = 0;
  const rebuilding = send("sync", {...sync, rebuild: true}).finally(() => { finished = true; });
  void rebuilding.catch(() => {});
  while (!finished) {
    const queryStart = performance.now();
    await send("query", {method: "workspace/symbol", params: {query: "main"}, documents: [], openUris: []});
    maxQuery = Math.max(maxQuery, performance.now() - queryStart); queries++;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const forced = await rebuilding;
  assert.equal(forced.stats.files, cold.stats.files); assert.equal(forced.stats.symbols, cold.stats.symbols);
  assert.equal(forced.stats.reused, 0); assert.equal(forced.stats.parsed, forced.stats.files); assert.equal(forced.stats.skipped, cold.stats.skipped);
  console.log(JSON.stringify({phase: "forced", ms: Math.round(performance.now() - started), files: forced.stats.files, symbols: forced.stats.symbols,
    parsed: forced.stats.parsed, reused: forced.stats.reused, skipped: forced.stats.skipped, queries, maxQueryMs: Math.round(maxQuery), wholeProcessPeakMiB: Math.round(peak / 1024 / 1024)}));
} finally { clearInterval(monitor); await worker.terminate(); }
