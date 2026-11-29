import { parentPort } from "node:worker_threads";
import { readFile, stat } from "node:fs/promises";
import { BuiltinParser } from "./parser";
import { BuiltinIndex } from "./index";
import { packFile, unpackFile, type PackedFile } from "./codec";
import { BUILTIN_SCHEMA, emptyBuiltinStats, type IndexedFile } from "./model";
import { SnapshotCache } from "./snapshotCache";
import type { BuiltinCacheLocation } from "./cachePolicy";

interface DiskEntry { mtime: number; ctime: number; size: number; modelBytes?: number; model: IndexedFile }
interface WorkerMessage { id: number; method: string; params: any }
const parser = new BuiltinParser(), index = new BuiltinIndex();
let disk = new Map<string, DiskEntry>();
let stats = emptyBuiltinStats();
let cache = new SnapshotCache({}), cacheIdentity = "", initialized = false;
let key = "", maximumBytes = 128 * 1024 * 1024;
const overlays = new Set<string>();
const overlaySizes = new Map<string, number>();
let overlayBytes = 0;
let pending: Promise<unknown> = Promise.resolve();

parentPort?.on("message", (message: WorkerMessage) => {
  pending = pending.then(async () => {
    try { parentPort?.postMessage({ id: message.id, result: await handle(message.method, message.params), stats }); }
    catch (error) {
      if (message.method === "sync" || message.method === "initialize") { stats.state = "failed"; stats.detail = String(error); }
      parentPort?.postMessage({ id: message.id, error: String(error), stats });
    }
  });
});

async function handle(method: string, params: any): Promise<unknown> {
  if (method === "initialize") {
    maximumBytes = params.maximumBytes;
    await parser.initialize(params.assets);
    if ("cacheFile" in params) await configureCache(params);
    initialized = true; return true;
  }
  if (!initialized) throw new Error("Tree-sitter worker is not initialized");
  if (method === "sync") {
    maximumBytes = params.maximumBytes;
    if ("cacheFile" in params) await configureCache(params);
    stats = { ...emptyBuiltinStats(), state: "indexing", cacheLoaded: stats.cacheLoaded, ...cache.status };
    parentPort?.postMessage({ stats });
    const previous = key === params.key ? disk : new Map<string, DiskEntry>();
    const next = new Map<string, DiskEntry>();
    let bytes = 0;
    for (let i = 0; i < params.files.length; i++) {
      const file = params.files[i];
      try {
        const info = await stat(file.path);
        if (!info.isFile() || info.size > params.maximumFileSize) { stats.skipped++; continue; }
        const cached = previous.get(file.uri);
        const unchanged = cached && cached.mtime === info.mtimeMs && cached.ctime === info.ctimeMs && cached.size === info.size;
        let model: IndexedFile;
        if (unchanged) model = cached.model;
        else {
          const buffer = await readFile(file.path);
          if (buffer.includes(0)) { stats.skipped++; continue; }
          const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
          model = unpackFile(packFile(parser.parse(file.uri, text)));
        }
        const size = unchanged && cached.modelBytes !== undefined ? cached.modelBytes : Buffer.byteLength(JSON.stringify(packFile(model)));
        if (bytes + size > maximumBytes) { stats.skipped++; stats.detail = "Index size budget reached; increase cInsight.builtin.maximumIndexSize to include more files."; continue; }
        bytes += size;
        next.set(file.uri, { mtime: info.mtimeMs, ctime: info.ctimeMs, size: info.size, modelBytes: size, model });
        if (unchanged) stats.reused++; else stats.parsed++;
      } catch (error) {
        stats.skipped++; stats.detail = "Some files could not be read or parsed as supported UTF-8 source files.";
        if (stats.skipped <= 10) parentPort?.postMessage({ warning: `Skipped source file ${file.uri}: ${String(error)}` });
      }
      if (i % 32 === 0) {
        parentPort?.postMessage({ stats: { ...stats, files: next.size } });
        await new Promise(resolve => setImmediate(resolve));
      }
    }
    const changed = key !== params.key || stats.parsed > 0 || previous.size !== next.size;
    disk = next; key = params.key;
    index.replace([...disk.values()].map(entry => entry.model));
    overlays.clear();
    overlaySizes.clear(); overlayBytes = 0;
    refreshStats();
    await cache.save(changed, key, maximumBytes, async function* snapshot(): AsyncIterable<string> {
      yield `{"schema":${JSON.stringify(BUILTIN_SCHEMA)},"key":${JSON.stringify(key)},"files":[`;
      let first = true;
      for (const [uri, entry] of disk) {
        if (!first) yield ","; first = false;
        yield JSON.stringify([uri, { ...entry, model: packFile(entry.model) }]);
      }
      yield "]}";
    });
    Object.assign(stats, cache.status);
    return stats;
  }
  if (method === "query") {
    // Dirty buffers are an in-memory overlay only. They never enter snapshots.
    for (const document of params.documents ?? []) {
      if (Buffer.byteLength(document.text) > params.maximumFileSize) throw new Error("Open document exceeds cInsight.builtin.maximumFileSize");
      const existing = index.files.get(document.uri);
      const hash = (await import("node:crypto")).createHash("sha256").update(document.text).digest("hex");
      if (existing?.hash !== hash) {
        const packed = packFile(parser.parse(document.uri, document.text));
        const size = Buffer.byteLength(JSON.stringify(packed));
        const bytes = overlayBytes - (overlaySizes.get(document.uri) ?? 0) + size;
        if (bytes > maximumBytes) throw new Error("Unsaved source models exceed cInsight.builtin.maximumIndexSize");
        index.update(unpackFile(packed)); overlays.add(document.uri);
        overlayBytes = bytes; overlaySizes.set(document.uri, size);
      }
    }
    // Closing/reverting an unsaved buffer restores the disk model.
    const open = new Set<string>(params.openUris);
    for (const uri of overlays) {
      const saved = disk.get(uri)?.model;
      if (!open.has(uri)) {
        if (saved) index.update(saved); else index.remove(uri);
        overlays.delete(uri); overlayBytes -= overlaySizes.get(uri) ?? 0; overlaySizes.delete(uri);
      }
    }
    refreshStats();
    return index.query(params.method, params.params);
  }
  if (method === "stats") return stats;
  throw new Error(`Unknown Tree-sitter worker operation: ${method}`);
}

async function configureCache(params: BuiltinCacheLocation & { legacyCacheFile?: string; key?: string }): Promise<void> {
  const identity = JSON.stringify([params.cacheFile, params.projectRoot, params.memoryReason, params.legacyCacheFile]);
  if (identity === cacheIdentity) return;
  cacheIdentity = identity;
  cache = new SnapshotCache(params, params.legacyCacheFile);
  disk.clear(); key = ""; stats.cacheLoaded = false;
  const saved = await cache.load(maximumBytes, params.key);
  if (saved) {
    try {
      const decoded = (saved.files as Array<[string, Omit<DiskEntry, "model"> & { model: PackedFile }]>).map(([uri, entry]) => [uri, { ...entry, model: unpackFile(entry.model) }] as const);
      disk = new Map(decoded); key = saved.key; stats.cacheLoaded = true;
    } catch { /* A structurally invalid model must not prevent rebuilding. */ }
  }
  Object.assign(stats, cache.status);
}

function refreshStats(): void {
  stats.state = "ready"; stats.files = index.files.size; stats.symbols = 0; stats.occurrences = 0; stats.parseErrorFiles = 0;
  for (const file of index.files.values()) {
    stats.symbols += file.symbols.length; stats.occurrences += file.occurrences.length;
    if (file.errors) stats.parseErrorFiles++;
  }
}
