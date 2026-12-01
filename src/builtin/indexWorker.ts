import { parentPort } from "node:worker_threads";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { BuiltinParser } from "./parser";
import { BuiltinIndex } from "./index";
import { packFile, unpackFile, type PackedFile } from "./codec";
import { BUILTIN_SCHEMA, emptyBuiltinStats, type IndexedFile, type BuiltinSkipReason } from "./model";
import { decodeSource, encodingFingerprint, SourceDecodingError, type SourceEncodingPolicy, type DecodedSource } from "./sourceEncoding";
import { SnapshotCache } from "./snapshotCache";
import { SnapshotScheduler } from "./snapshotScheduler";
import type { BuiltinCacheLocation } from "./cachePolicy";

interface SourceFile { uri: string; path: string; encodingPolicy?: SourceEncodingPolicy }
interface DiskEntry { mtime: number; ctime: number; size: number; modelBytes: number; model: IndexedFile; encodingPolicy: string; encoding: string; origin: DecodedSource["origin"]; fallback: boolean }
interface WorkerMessage { id: number; method: string; params: any }
interface SnapshotJob { cache: SnapshotCache; key: string; maximumBytes: number; revision: number; changed: boolean }
const parser = new BuiltinParser(), index = new BuiltinIndex();
let disk = new Map<string, DiskEntry>(), candidates = new Map<string, SourceFile>();
const skipped = new Map<string, BuiltinSkipReason>();
let encodings: Record<string, number> = {}, encodingFallbacks = 0, guessedFiles = 0;
let diskBytes = 0, revision = 0, persistedRevision = -1, foreground = 0;
let stats = emptyBuiltinStats();
let cache = new SnapshotCache({}), cacheIdentity = "", initialized = false;
let key = "", maximumBytes = 128 * 1024 * 1024;
const overlays = new Set<string>(), overlaySizes = new Map<string, number>();
let overlayBytes = 0, pending: Promise<unknown> = Promise.resolve();
const writer = new SnapshotScheduler<SnapshotJob>(saveSnapshot, publishPersistence, 750, error => {
  parentPort?.postMessage({ warning: `Snapshot writer failed: ${String(error)}` });
});

parentPort?.on("message", (message: WorkerMessage) => {
  pending = pending.then(async () => {
    const busy = message.method !== "flush" && message.method !== "stats";
    if (busy) foreground++;
    try { parentPort?.postMessage({ id: message.id, result: await handle(message.method, message.params), stats }); }
    catch (error) {
      if (message.method === "sync" || message.method === "initialize") { stats.state = "failed"; stats.detail = String(error); }
      parentPort?.postMessage({ id: message.id, error: String(error), stats });
    } finally { if (busy) foreground--; }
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
  if (method === "sync") return synchronize(params);
  if (method === "flush") { await writer.flush(); publishPersistence(); return stats; }
  if (method === "query") {
    // Dirty buffers remain a separate in-memory layer; snapshots capture disk entries only.
    for (const document of params.documents ?? []) {
      if (Buffer.byteLength(document.text) > params.maximumFileSize) throw new Error("Open document exceeds cInsight.builtin.maximumFileSize");
      if (index.files.get(document.uri)?.hash !== createHash("sha256").update(document.text).digest("hex")) {
        const packed = packFile(parser.parse(document.uri, document.text)), size = Buffer.byteLength(JSON.stringify(packed));
        const bytes = overlayBytes - (overlaySizes.get(document.uri) ?? 0) + size;
        if (bytes > maximumBytes) throw new Error("Unsaved source models exceed cInsight.builtin.maximumIndexSize");
        index.update(unpackFile(packed)); overlays.add(document.uri); overlayBytes = bytes; overlaySizes.set(document.uri, size);
      }
    }
    const open = new Set<string>(params.openUris);
    for (const uri of overlays) if (!open.has(uri)) restoreOverlay(uri);
    refreshStats();
    return index.query(params.method, params.params);
  }
  if (method === "stats") return stats;
  throw new Error(`Unknown Tree-sitter worker operation: ${method}`);
}

async function synchronize(params: any): Promise<unknown> {
  maximumBytes = params.maximumBytes;
  if ("cacheFile" in params) await configureCache(params);
  const full = params.mode !== "incremental";
  if (!full && key !== params.key) throw new Error("Full synchronization is required after an index configuration change");
  stats = { ...emptyBuiltinStats(), state: "indexing", cacheLoaded: stats.cacheLoaded, updateMode: full ? "full" : "incremental", checked: 0 };
  publishPersistence();
  for (const uri of overlays) restoreOverlay(uri);
  let changed = key !== params.key;
  if (changed) { disk.clear(); candidates.clear(); skipped.clear(); diskBytes = 0; resetEncodingStats(); index.replace([]); }
  const beforeBytes = diskBytes;
  if (full) {
    candidates = new Map((params.files as SourceFile[]).map(file => [file.uri, file]));
    for (const uri of disk.keys()) if (!candidates.has(uri)) changed = removeDisk(uri) || changed;
    for (const uri of skipped.keys()) if (!candidates.has(uri)) skipped.delete(uri);
  } else {
    for (const uri of params.deleted ?? []) { candidates.delete(uri); skipped.delete(uri); changed = removeDisk(uri) || changed; }
    for (const file of params.files as SourceFile[]) candidates.set(file.uri, file);
  }
  const files: SourceFile[] = full ? [...candidates.values()] : params.files;
  for (let i = 0; i < files.length; i++) {
    changed = await updateFile(files[i], params.maximumFileSize, !full) || changed;
    if (i % 32 === 0) { parentPort?.postMessage({ stats: { ...stats, files: disk.size } }); await turn(); }
  }
  // Only a released budget requires revisiting previously omitted candidates.
  if (!full && diskBytes < beforeBytes) {
    const checked = new Set(files.map(file => file.uri));
    for (const [uri, reason] of skipped) if (reason === "budget" && !checked.has(uri) && candidates.has(uri)) {
      changed = await updateFile(candidates.get(uri)!, params.maximumFileSize) || changed;
    }
  }
  key = params.key;
  stats.reused = Math.max(0, disk.size - stats.parsed); stats.skipped = skipped.size;
  stats.skipReasons = {};
  for (const reason of skipped.values()) stats.skipReasons[reason] = (stats.skipReasons[reason] ?? 0) + 1;
  if ([...skipped.values()].includes("budget")) stats.detail = "Index size budget reached; increase cInsight.builtin.maximumIndexSize to include more files.";
  else if (skipped.size) stats.detail = "Some source files were skipped; check skip reasons and files.encoding / files.autoGuessEncoding.";
  refreshStats();
  if (changed) revision++;
  if (cache.location.cacheFile && (changed || !cache.status.cacheSaved || cache.needsMigration)) {
    writer.schedule({ cache, key, maximumBytes, revision, changed: revision !== persistedRevision });
  }
  publishPersistence(); return stats;
}

async function updateFile(file: SourceFile, maximumFileSize: number, notified = false): Promise<boolean> {
  stats.checked = (stats.checked ?? 0) + 1;
  const previous = disk.get(file.uri);
  const policy = encodingFingerprint(file.encodingPolicy);
  let stage: BuiltinSkipReason = "read";
  try {
    const info = await stat(file.path);
    if (!info.isFile() || info.size > maximumFileSize) { skipped.set(file.uri, info.isFile() ? "size" : "read"); return removeDisk(file.uri); }
    const sameMetadata = previous && previous.mtime === info.mtimeMs && previous.ctime === info.ctimeMs && previous.size === info.size;
    if (sameMetadata && previous.encodingPolicy === policy && !notified) { skipped.delete(file.uri); return false; }
    const buffer = await readFile(file.path);
    const decoded = decodeSource(buffer, file.encodingPolicy), { text } = decoded;
    const same = previous?.model.hash === createHash("sha256").update(text).digest("hex");
    if (same && sameMetadata && previous.encodingPolicy === policy) { skipped.delete(file.uri); return false; }
    stage = "parse";
    const model = same ? previous.model : unpackFile(packFile(parser.parse(file.uri, text)));
    const modelBytes = same ? previous.modelBytes : Buffer.byteLength(JSON.stringify(packFile(model)));
    if (diskBytes - (previous?.modelBytes ?? 0) + modelBytes > maximumBytes) { skipped.set(file.uri, "budget"); return removeDisk(file.uri); }
    diskBytes += modelBytes - (previous?.modelBytes ?? 0);
    if (previous) countEncoding(previous, -1);
    const entry: DiskEntry = { mtime: info.mtimeMs, ctime: info.ctimeMs, size: info.size, modelBytes, model, encodingPolicy: policy, encoding: decoded.encoding, origin: decoded.origin, fallback: decoded.fallback };
    disk.set(file.uri, entry); countEncoding(entry, 1); skipped.delete(file.uri);
    if (!same) { index.update(model); stats.parsed++; }
    return true;
  } catch (error) {
    skipped.set(file.uri, error instanceof SourceDecodingError ? error.reason : stage);
    if (skipped.size <= 10) parentPort?.postMessage({ warning: `Skipped source file ${file.uri}: ${String(error)}` });
    return removeDisk(file.uri);
  }
}

function removeDisk(uri: string): boolean {
  const entry = disk.get(uri); if (!entry) return false;
  countEncoding(entry, -1);
  diskBytes -= entry.modelBytes; disk.delete(uri); index.remove(uri); return true;
}
function countEncoding(entry: DiskEntry, delta: number): void {
  const count = (encodings[entry.encoding] ?? 0) + delta;
  if (count) encodings[entry.encoding] = count; else delete encodings[entry.encoding];
  if (entry.fallback) encodingFallbacks += delta;
  if (entry.origin === "guess") guessedFiles += delta;
}
function resetEncodingStats(): void { encodings = {}; encodingFallbacks = 0; guessedFiles = 0; }
function restoreOverlay(uri: string): void {
  const saved = disk.get(uri)?.model;
  if (saved) index.update(saved); else index.remove(uri);
  overlays.delete(uri); overlayBytes -= overlaySizes.get(uri) ?? 0; overlaySizes.delete(uri);
}
function refreshStats(): void { Object.assign(stats, index.statistics, { state: "ready", encodings: { ...encodings }, encodingFallbacks, guessedFiles }); }
function publishPersistence(): void {
  const persistence = writer.state;
  Object.assign(stats, cache.status, { persistence, cacheSaved: persistence === "idle" && persistedRevision === revision && cache.status.cacheSaved });
  if (persistence !== "idle" && cache.location.cacheFile) stats.cacheMode = "project";
  parentPort?.postMessage({ stats });
}
async function saveSnapshot(job: SnapshotJob, current: () => boolean): Promise<void> {
  // A delayed job may start in the middle of an async foreground synchronization.
  // Capture only after that transaction finishes; recheck the generation without another await.
  while (foreground && current()) await new Promise(resolve => setTimeout(resolve, 2));
  if (!current()) return;
  // Entries/models are immutable. Capturing references once prevents mixed-generation snapshots.
  const entries = [...disk.entries()];
  await job.cache.save(job.changed, job.key, job.maximumBytes, async function* () {
    yield `{"schema":${JSON.stringify(BUILTIN_SCHEMA)},"key":${JSON.stringify(job.key)},"files":[`;
    let first = true, started = performance.now();
    for (const [uri, entry] of entries) {
      if (!current()) return;
      if (!first) yield ","; first = false;
      yield JSON.stringify([uri, { ...entry, model: packFile(entry.model) }]);
      if (performance.now() - started >= 4) {
        await turn();
        while (foreground && current()) await new Promise(resolve => setTimeout(resolve, 2));
        started = performance.now();
      }
    }
    yield "]}";
  }, current);
  if (current() && job.cache === cache && cache.status.cacheSaved) persistedRevision = job.revision;
}
async function configureCache(params: BuiltinCacheLocation & { legacyCacheFile?: string; key?: string }): Promise<void> {
  const identity = JSON.stringify([params.cacheFile, params.projectRoot, params.memoryReason, params.legacyCacheFile]);
  if (identity === cacheIdentity) return;
  writer.cancel(); cacheIdentity = identity; cache = new SnapshotCache(params, params.legacyCacheFile);
  disk.clear(); candidates.clear(); skipped.clear(); overlays.clear(); overlaySizes.clear(); overlayBytes = 0; diskBytes = 0;
  resetEncodingStats();
  key = ""; stats.cacheLoaded = false; index.replace([]); revision++; persistedRevision = -1;
  const saved = await cache.load(maximumBytes, params.key);
  if (saved) {
    try {
      const decoded = (saved.files as Array<[string, Omit<DiskEntry, "model"> & { model: PackedFile }]>).map(([uri, entry]) => {
        const model = unpackFile(entry.model), modelBytes = entry.modelBytes ?? Buffer.byteLength(JSON.stringify(entry.model));
        return [uri, { ...entry, model, modelBytes }] as const;
      });
      disk = new Map(decoded); diskBytes = decoded.reduce((bytes, [, entry]) => bytes + entry.modelBytes, 0);
      for (const [, entry] of decoded) countEncoding(entry, 1);
      key = saved.key; stats.cacheLoaded = true; index.replace(decoded.map(([, entry]) => entry.model));
      if (cache.status.cacheSaved) persistedRevision = revision;
    } catch { disk.clear(); diskBytes = 0; /* Invalid models are rebuilt from source. */ }
  }
  Object.assign(stats, cache.status);
}
function turn(): Promise<void> { return new Promise(resolve => setImmediate(resolve)); }
